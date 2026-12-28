#!/bin/bash
# Ensaio de failover ponta a ponta: derruba e religa backends com o proxy no ar, por TCP e por TLS.
# Sai com erro se alguma requisição cair no lugar errado. Não toca no routing.db do projeto.
#
# Uso: test_failover.sh [caminho-do-binário]

repo_dir="$(cd "$(dirname "$0")/../.." && pwd)"
proxy_bin="${1:-$repo_dir/target/debug/edge-proxy}"
work_dir="$(mktemp -d)"
failures=0
pids=()

# Encerra o que subiu e apaga só o diretório temporário criado acima.
cleanup() {
  kill "${pids[@]}" 2>/dev/null
  wait "${pids[@]}" 2>/dev/null
  rm -rf "$work_dir"
}
trap cleanup EXIT

# Sobe um servidor HTTP que responde o próprio nome; guarda o PID em last_pid.
start_backend() {
  local name="$1" ip="$2" port="$3"
  mkdir -p "$work_dir/$name"
  echo "$name" > "$work_dir/$name/index.html"
  python3 -m http.server "$port" --bind "$ip" -d "$work_dir/$name" >/dev/null 2>&1 &
  last_pid=$!
  pids+=("$last_pid")
}

# Faz N requisições e exige a mesma resposta em todas; "none" significa conexão encerrada sem resposta.
expect_all() {
  local step="$1" expected="$2" count="$3" url="$4" matched=0 body
  for _ in $(seq "$count"); do
    body="$(curl -sk -m 12 "$url" || echo none)"
    [ "$body" = "$expected" ] && matched=$((matched + 1))
  done
  if [ "$matched" -eq "$count" ]; then
    echo "OK    $step: $matched/$count em $expected"
  else
    echo "FALHA $step: $matched/$count em $expected"
    failures=$((failures + 1))
  fi
}

# Espera a sonda registrar uma transição no log (até 15 s).
wait_for_log() {
  for _ in $(seq 75); do
    grep -q "$1" "$work_dir/proxy.log" && return 0
    sleep 0.2
  done
  echo "FALHA a sonda não registrou: $1"
  failures=$((failures + 1))
}

if [ ! -x "$proxy_bin" ]; then
  echo "Binário não encontrado: $proxy_bin (rode 'task build:build')"
  exit 1
fi

# Um backend em IPv4 e outro em IPv6: a sonda já errou o formato do endereço IPv6.
sqlite3 "$work_dir/routing.db" < "$repo_dir/sql/create_routing_db.sql"
sqlite3 "$work_dir/routing.db" "DELETE FROM backends;
INSERT INTO backends (id, app, region, country, wg_ip, port, healthy, weight, soft_limit, hard_limit)
VALUES ('vps-a', 'web', 'sa', 'BR', '127.0.0.1', 19001, 1, 1, 100, 200),
       ('vps-b', 'web', 'sa', 'BR', '::1', 19002, 1, 1, 100, 200);"

start_backend vps-a 127.0.0.1 19001
backend_a_pid=$last_pid
start_backend vps-b ::1 19002
backend_b_pid=$last_pid

EDGEPROXY_LISTEN_ADDR=127.0.0.1:19080 \
EDGEPROXY_DB_PATH="$work_dir/routing.db" \
EDGEPROXY_DB_RELOAD_SECS=1 \
EDGEPROXY_TLS_ENABLED=true \
EDGEPROXY_TLS_LISTEN_ADDR=127.0.0.1:19443 \
EDGEPROXY_HEALTH_CHECK_INTERVAL_SECS=1 \
  "$proxy_bin" > "$work_dir/proxy.log" 2>&1 &
pids+=($!)
wait_for_log "backends=2"

tcp_url=http://127.0.0.1:19080/
tls_url=https://127.0.0.1:19443/

expect_all "as duas de pé" vps-a 5 "$tcp_url"

kill "$backend_a_pid"
wait "$backend_a_pid" 2>/dev/null
expect_all "vps-a caiu, sonda ainda não viu (TCP)" vps-b 10 "$tcp_url"
expect_all "vps-a caiu (TLS)" vps-b 5 "$tls_url"
wait_for_log "vps-a is now unhealthy"

start_backend vps-a 127.0.0.1 19001
backend_a_pid=$last_pid
wait_for_log "vps-a is now healthy"
expect_all "vps-a voltou, afinidade mantém o cliente" vps-b 5 "$tcp_url"

kill "$backend_b_pid"
wait "$backend_b_pid" 2>/dev/null
expect_all "vps-b caiu, vps-a assume" vps-a 10 "$tcp_url"

kill "$backend_a_pid"
wait "$backend_a_pid" 2>/dev/null
expect_all "as duas fora" none 2 "$tcp_url"

if [ "$failures" -gt 0 ]; then
  echo "--- log do proxy"
  grep -E "WARN|ERROR|is now" "$work_dir/proxy.log" | tail -20
  exit 1
fi
echo "Failover aprovado."
