#!/usr/bin/env bash
# Compara o desempenho de dois ou mais binários do proxy na mesma máquina Linux.
# Alterna os binários a cada rodada, para que ruído da máquina atinja todos por igual.
#
# Uso (como root): unshare -n ./bench_compare.sh nome=comando [nome=comando ...]
#   ex.: unshare -n ./bench_compare.sh glibc=./edge-glibc musl=./edge-musl
# Exige: nginx, wrk, sqlite3, taskset, ip. Variáveis: ROUNDS (3), SECONDS_PER_RUN (3).
# Saída: uma linha por medição, "cenário binário rodada req/s p99 erros cpu_s rss_kb".

set -u
rounds="${ROUNDS:-3}"
duration="${SECONDS_PER_RUN:-3}"
bind_ip="10.9.0.1"
work_dir="$(mktemp -d)"
nginx_pid=""
proxy_pid=""

# Encerra o que subiu e apaga só o diretório temporário criado acima.
cleanup() {
  [ -n "$proxy_pid" ] && kill "$proxy_pid" 2>/dev/null
  [ -n "$nginx_pid" ] && kill "$nginx_pid" 2>/dev/null
  wait 2>/dev/null
  rm -rf "$work_dir"
}
trap cleanup EXIT

# Recusa rodar na rede da máquina: os ajustes de sysctl abaixo só valem num namespace próprio.
require_isolated_network() {
  if [ "$(ip -o link show | grep -vc ' lo:')" -ne 0 ]; then
    echo "rode dentro de 'unshare -n': há interfaces de rede da máquina visíveis" >&2
    exit 1
  fi
  ip link set lo up
  ip addr add "$bind_ip/32" dev lo
  sysctl -qw net.ipv4.tcp_tw_reuse=1 net.ipv4.ip_local_port_range="1024 65000" net.core.somaxconn=4096
}

# Backend HTTP: resposta pequena em / e arquivo de 1 MiB em /big.
start_backend() {
  mkdir -p "$work_dir/www" "$work_dir/tmp"
  echo ok > "$work_dir/www/index.html"
  head -c 1048576 /dev/zero > "$work_dir/www/big"
  chmod -R a+rX "$work_dir"
  cat > "$work_dir/nginx.conf" <<EOF
daemon off; worker_processes 2; user root root; pid $work_dir/nginx.pid; error_log $work_dir/nginx.err;
events { worker_connections 8192; }
http { access_log off; sendfile on; keepalive_requests 10000000;
  client_body_temp_path $work_dir/tmp/a; proxy_temp_path $work_dir/tmp/b; fastcgi_temp_path $work_dir/tmp/c;
  uwsgi_temp_path $work_dir/tmp/d; scgi_temp_path $work_dir/tmp/e;
  server { listen $bind_ip:9001 backlog=4096; root $work_dir/www; } }
EOF
  taskset -c 2,3 nginx -c "$work_dir/nginx.conf" -e "$work_dir/nginx.err" &
  nginx_pid=$!
  sqlite3 "$work_dir/routing.db" "CREATE TABLE backends (id TEXT PRIMARY KEY, app TEXT, region TEXT, country TEXT,
    wg_ip TEXT, port INTEGER, healthy INTEGER, weight INTEGER, soft_limit INTEGER, hard_limit INTEGER, deleted INTEGER DEFAULT 0);
    INSERT INTO backends VALUES ('b1','bench','sa','BR','$bind_ip',9001,1,1,50000,100000,0);"
}

# Sobe o proxy preso a dois núcleos e espera ele responder; guarda o PID em proxy_pid.
start_proxy() {
  local command="$1"
  # shellcheck disable=SC2086 # o comando pode trazer argumentos (ex.: carregador da glibc)
  EDGEPROXY_LISTEN_ADDR="$bind_ip:8080" EDGEPROXY_DB_PATH="$work_dir/routing.db" EDGEPROXY_REGION=sa \
    EDGEPROXY_TLS_ENABLED=true EDGEPROXY_TLS_LISTEN_ADDR="$bind_ip:8443" \
    taskset -c 0,1 $command > "$work_dir/proxy.log" 2>&1 &
  proxy_pid=$!
  for _ in $(seq 50); do
    [ "$(curl -s -m 1 "http://$bind_ip:8080/")" = ok ] && return 0
    sleep 0.1
  done
  echo "proxy não respondeu: $command" >&2
  tail -5 "$work_dir/proxy.log" >&2
  exit 1
}

# Tempo de CPU do proxy em centésimos de segundo (usuário + sistema).
proxy_cpu_ticks() { awk '{print $14 + $15}' "/proc/$proxy_pid/stat"; }

# Uma medição: carga com wrk, mais CPU e memória do proxy.
measure() {
  local scenario="$1" name="$2" round="$3" connections="$4" url="$5" before after rate p99 errors rss
  shift 5
  before="$(proxy_cpu_ticks)"
  taskset -c 2,3 wrk -t2 -c"$connections" -d"${duration}s" --latency "$@" "$url" > "$work_dir/wrk.out" 2>&1
  after="$(proxy_cpu_ticks)"
  rate="$(awk '/Requests\/sec/ {print $2}' "$work_dir/wrk.out")"
  p99="$(awk '$1 == "99%" {print $2}' "$work_dir/wrk.out")"
  errors="$(grep -E 'Socket errors|Non-2xx' "$work_dir/wrk.out" | tr -s ' ' '_' | tr -d '\n')"
  rss="$(awk '/VmHWM/ {print $2}' "/proc/$proxy_pid/status")"
  echo "$scenario $name $round ${rate:-0} ${p99:--} ${errors:-0} $(((after - before))) $rss"
}

require_isolated_network
start_backend
echo "cenário binário rodada req_s p99 erros cpu_centesimos rss_pico_kb"
for round in $(seq "$rounds"); do
  order=("$@")
  # Inverte a ordem nas rodadas pares, para ninguém ser sempre o primeiro.
  if [ $((round % 2)) -eq 0 ]; then
    order=()
    for entry in "$@"; do order=("$entry" "${order[@]}"); done
  fi
  for entry in "${order[@]}"; do
    name="${entry%%=*}"
    start_proxy "${entry#*=}"
    measure keepalive "$name" "$round" 100 "http://$bind_ip:8080/"
    measure new_conn "$name" "$round" 100 "http://$bind_ip:8080/" -H "Connection: close"
    measure tls_keepalive "$name" "$round" 100 "https://$bind_ip:8443/"
    measure tls_new_conn "$name" "$round" 100 "https://$bind_ip:8443/" -H "Connection: close"
    measure bulk_1mib "$name" "$round" 20 "http://$bind_ip:8080/big"
    kill "$proxy_pid"; wait "$proxy_pid" 2>/dev/null; proxy_pid=""
  done
done
