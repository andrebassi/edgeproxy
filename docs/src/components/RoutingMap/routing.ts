// Código de página: roda no navegador, dentro do mapa da home.
//
// Reproduz as regras do proxy, não uma animação inventada: a pontuação é a de
// src/domain/services/load_balancer.rs, e os limiares são os de src/infrastructure/health_checker.rs.

/** Regiões que o proxy conhece. */
export type Region = 'sa' | 'us' | 'eu' | 'ap';

/** Ponto no mapa com a geografia que o balanceador usa. */
export interface Place {
  city: string;
  country: string;
  region: Region;
  lon: number;
  lat: number;
}

/** Servidor da simulação: `up` é a verdade, `inRotation` é o que a sonda concluiu até agora. */
export interface Server extends Place {
  id: string;
  up: boolean;
  inRotation: boolean;
  probes: number;
  connections: number;
}

/** Três sondas com falha tiram da rota; duas com sucesso devolvem. */
export const UNHEALTHY_THRESHOLD = 3;
export const HEALTHY_THRESHOLD = 2;

/** Teto de tentativas por conexão, igual ao MAX_CONNECT_ATTEMPTS do proxy. */
export const MAX_ATTEMPTS = 3;

/** Baixo de propósito: com 100, como no exemplo real, a carga não apareceria na escala do mapa. */
const SOFT_LIMIT = 10;

/** Servidores espaçados o bastante para virarem alvo de toque num celular. */
export function createServers(): Server[] {
  const places: [string, Place][] = [
    ['gru', {city: 'São Paulo', country: 'BR', region: 'sa', lon: -46.6, lat: -23.5}],
    ['iad', {city: 'Virginia', country: 'US', region: 'us', lon: -77.5, lat: 39}],
    ['lax', {city: 'Los Angeles', country: 'US', region: 'us', lon: -118.2, lat: 34}],
    ['fra', {city: 'Frankfurt', country: 'DE', region: 'eu', lon: 8.7, lat: 50.1}],
    ['sin', {city: 'Singapore', country: 'SG', region: 'ap', lon: 103.8, lat: 1.3}],
    ['nrt', {city: 'Tokyo', country: 'JP', region: 'ap', lon: 139.7, lat: 35.7}],
    ['syd', {city: 'Sydney', country: 'AU', region: 'ap', lon: 151.2, lat: -33.9}],
  ];
  return places.map(([id, place]) => ({
    ...place,
    id,
    up: true,
    inRotation: true,
    probes: 0,
    connections: 0,
  }));
}

/** De onde partem as conexões. */
export const CLIENTS: Place[] = [
  {city: 'Recife', country: 'BR', region: 'sa', lon: -34.9, lat: -8},
  {city: 'Manaus', country: 'BR', region: 'sa', lon: -60, lat: -3.1},
  {city: 'Buenos Aires', country: 'AR', region: 'sa', lon: -58.4, lat: -34.6},
  {city: 'Bogotá', country: 'CO', region: 'sa', lon: -74.1, lat: 4.7},
  {city: 'Mexico City', country: 'MX', region: 'us', lon: -99.1, lat: 19.4},
  {city: 'Chicago', country: 'US', region: 'us', lon: -87.6, lat: 41.9},
  {city: 'Seattle', country: 'US', region: 'us', lon: -122.3, lat: 47.6},
  {city: 'Montreal', country: 'CA', region: 'us', lon: -73.6, lat: 45.5},
  {city: 'Lisbon', country: 'PT', region: 'eu', lon: -9.1, lat: 38.7},
  {city: 'Stockholm', country: 'SE', region: 'eu', lon: 18.1, lat: 59.3},
  {city: 'Kyiv', country: 'UA', region: 'eu', lon: 30.5, lat: 50.5},
  {city: 'Mumbai', country: 'IN', region: 'ap', lon: 72.9, lat: 19.1},
  {city: 'Seoul', country: 'KR', region: 'ap', lon: 127, lat: 37.6},
  {city: 'Manila', country: 'PH', region: 'ap', lon: 121, lat: 14.6},
  {city: 'Perth', country: 'AU', region: 'ap', lon: 115.9, lat: -32},
  {city: 'Auckland', country: 'NZ', region: 'ap', lon: 174.8, lat: -36.8},
];

/** Faixa geográfica: 0 mesmo país, 1 mesma região, 3 resto. A faixa 2 é a região do POP local, que o mapa não tem. */
export function geoScore(server: Place, client: Place): number {
  if (server.country === client.country) {
    return 0;
  }
  return server.region === client.region ? 1 : 3;
}

/** Pontuação do balanceador; vence a menor. */
export function score(server: Server, client: Place): number {
  return geoScore(server, client) * 100 + server.connections / SOFT_LIMIT;
}

/** Melhor servidor em rota, ignorando os que já falharam para esta conexão. */
export function pickServer(servers: Server[], client: Place, failedIds: string[]): Server | undefined {
  let best: Server | undefined;
  for (const server of servers) {
    if (!server.inRotation || failedIds.includes(server.id)) {
      continue;
    }
    if (!best || score(server, client) < score(best, client)) {
      best = server;
    }
  }
  return best;
}

/** Uma rodada de sondas. Devolve os servidores que mudaram de situação ou de contagem. */
export function probeServers(servers: Server[]): Server[] {
  const changed: Server[] = [];
  for (const server of servers) {
    if (server.up === server.inRotation) {
      server.probes = 0;
      continue;
    }
    server.probes += 1;
    const threshold = server.up ? HEALTHY_THRESHOLD : UNHEALTHY_THRESHOLD;
    if (server.probes >= threshold) {
      server.inRotation = server.up;
      server.probes = 0;
    }
    changed.push(server);
  }
  return changed;
}

/** Converte coordenada em fração da largura e da altura; mesma janela de scripts/generate_land_dots.py. */
export function project(place: {lon: number; lat: number}): {x: number; y: number} {
  return {x: (place.lon + 170) / 360, y: (76 - place.lat) / 132};
}
