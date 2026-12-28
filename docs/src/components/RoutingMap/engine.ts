// Código de página: roda no navegador. Simula o tráfego e desenha no canvas; não conhece React.

import landDots from './landDots.json';
import {
  CLIENTS,
  MAX_ATTEMPTS,
  createServers,
  pickServer,
  probeServers,
  project,
  type Place,
  type Server,
} from './routing';

/** Uma sonda por segundo de tela equivale aos 5 s reais: a cena corre cerca de 5 vezes mais rápido. */
const PROBE_INTERVAL = 1000;
/** Ritmo de chegada: mais denso que isto e as linhas viram uma mancha. */
const SPAWN_INTERVAL = 240;
/** Servidor mudo segura a tentativa por 3 s reais, na mesma escala da sonda. */
const SILENCE = 600;
/** Duração da entrada do mapa. */
const REVEAL = 1300;
/** Vida do anel que marca a chegada de uma conexão. */
const PULSE_LIFE = 700;
/** Trava o passo do relógio: sem isso, voltar de outra aba soltaria segundos de tráfego de uma vez. */
const MAX_STEP = 60;

/** Posição em pixels CSS dentro do canvas. */
interface Point {
  x: number;
  y: number;
}

/** Conexão em curso, da partida até ser encerrada. */
interface Trip {
  client: Place;
  server: Server;
  from: Point;
  failedIds: string[];
  phase: 'flying' | 'waiting' | 'connected';
  startedAt: number;
  endsAt: number;
}

/** Anel que se abre quando uma conexão chega ou falha. */
interface Pulse extends Point {
  startedAt: number;
  failed: boolean;
}

/** O que a interface precisa saber. */
export interface Snapshot {
  servers: Server[];
  answered: number;
  rerouted: number;
  refused: number;
  focusedId?: string;
}

/** Cores lidas do CSS, para o canvas seguir o tema claro ou escuro. */
interface Palette {
  land: string;
  traffic: string;
  alert: string;
  client: string;
}

/** Ponto na curva entre dois lugares, arqueada para cima conforme a distância. */
function arcPoint(from: Point, to: Point, progress: number): Point {
  const rest = 1 - progress;
  const controlX = (from.x + to.x) / 2;
  const controlY = (from.y + to.y) / 2 - Math.hypot(to.x - from.x, to.y - from.y) * 0.34;
  return {
    x: rest * rest * from.x + 2 * rest * progress * controlX + progress * progress * to.x,
    y: rest * rest * from.y + 2 * rest * progress * controlY + progress * progress * to.y,
  };
}

/** Simulação e desenho do mapa. */
export class RoutingEngine {
  private readonly servers = createServers();
  private readonly context: CanvasRenderingContext2D;
  private readonly land = document.createElement('canvas');
  private palette: Palette = {land: '', traffic: '', alert: '', client: ''};
  private trips: Trip[] = [];
  private pulses: Pulse[] = [];
  private width = 0;
  private height = 0;
  private ratio = 1;
  private clock = 0;
  private lastFrame = 0;
  private lastProbe = 0;
  private lastSpawn = 0;
  private frame = 0;
  private autoplay = true;
  private autoplayAt = 3200;
  private autoplayStep = 0;
  private counts = {answered: 0, rerouted: 0, refused: 0};
  private focusedId?: string;

  /** `still` atende quem pediu menos movimento: nada anima, e cada clique redesenha a cena parada. */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly still: boolean,
    private readonly onChange: (snapshot: Snapshot) => void,
  ) {
    this.context = canvas.getContext('2d')!;
  }

  /** Relê tamanho e cores; chamado na carga, no redimensionamento e na troca de tema. */
  refresh(): void {
    const box = this.canvas.getBoundingClientRect();
    const style = getComputedStyle(this.canvas);
    const read = (name: string) => style.getPropertyValue(name).trim();
    this.palette = {
      land: read('--ep-land'),
      traffic: read('--ep-traffic-line'),
      alert: read('--ep-alert'),
      client: read('--ep-client'),
    };
    if (box.width !== this.width) {
      // As conexões em voo guardam posição em pixels da largura antiga.
      this.clearTrips();
    }
    this.ratio = Math.min(window.devicePixelRatio || 1, 2);
    this.width = box.width;
    this.height = box.height;
    for (const target of [this.canvas, this.land]) {
      target.width = Math.round(box.width * this.ratio);
      target.height = Math.round(box.height * this.ratio);
    }
    this.drawLand();
    this.draw();
  }

  /** Retoma a cena de onde parou. */
  play(): void {
    if (this.still || this.frame) {
      return;
    }
    this.lastFrame = performance.now();
    const loop = (now: number) => {
      this.step(Math.min(Math.max(now - this.lastFrame, 0), MAX_STEP));
      this.lastFrame = now;
      this.draw();
      this.frame = requestAnimationFrame(loop);
    };
    this.frame = requestAnimationFrame(loop);
  }

  /** Congela a cena. */
  pause(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** Clique do visitante: a partir daqui a cena é dele, e a sequência automática para. */
  toggleByUser(id: string): void {
    this.autoplay = false;
    this.toggle(id);
  }

  /** Entrega uma cópia: o React compara referências, e o estado interno muda no lugar. */
  private publish(): void {
    this.onChange({
      ...this.counts,
      servers: this.servers.map((server) => ({...server})),
      focusedId: this.focusedId,
    });
  }

  /** Zera o que está em curso, junto com a carga que isso representava. */
  private clearTrips(): void {
    this.trips = [];
    this.pulses = [];
    this.servers.forEach((server) => {
      server.connections = 0;
    });
  }

  /** Liga ou desliga um servidor; a sonda só descobre depois. */
  private toggle(id: string): void {
    const server = this.servers.find((candidate) => candidate.id === id)!;
    server.up = !server.up;
    server.probes = 0;
    this.focusedId = id;
    if (!server.up) {
      // Conexão já estabelecida cai junto com o servidor, como no proxy real.
      this.trips = this.trips.filter((trip) => trip.server !== server || trip.phase !== 'connected');
      server.connections = this.trips.filter((trip) => trip.server === server).length;
    }
    if (this.still) {
      server.inRotation = server.up;
      this.draw();
    }
    this.publish();
  }

  /** Avança o relógio da cena: sondas, novas conexões, sequência automática e fases. */
  private step(elapsed: number): void {
    this.clock += elapsed;
    if (this.clock - this.lastProbe >= PROBE_INTERVAL) {
      this.lastProbe = this.clock;
      probeServers(this.servers);
      this.publish();
    }
    if (this.clock > REVEAL * 0.6 && this.clock - this.lastSpawn >= SPAWN_INTERVAL) {
      this.lastSpawn = this.clock;
      const client = CLIENTS[Math.floor(Math.random() * CLIENTS.length)];
      this.launch(client, this.place(client), []);
    }
    if (this.autoplay && this.clock >= this.autoplayAt) {
      // Derruba e religa um servidor por vez, para quem só olha também ver o failover.
      const sequence = ['fra', 'gru', 'nrt'];
      this.toggle(sequence[Math.floor(this.autoplayStep / 2) % sequence.length]);
      this.autoplayStep += 1;
      this.autoplayAt = this.clock + (this.autoplayStep % 2 ? 7000 : 5000);
    }
    // `advance` abre tentativas novas em this.trips; por isso a lista atual sai antes de ser percorrida.
    const current = this.trips;
    this.trips = [];
    for (const trip of current) {
      if (this.clock < trip.endsAt || this.advance(trip)) {
        this.trips.push(trip);
      }
    }
    this.pulses = this.pulses.filter((pulse) => this.clock - pulse.startedAt < PULSE_LIFE);
  }

  /** Abre uma tentativa a partir de um ponto; sem candidato, a conexão fica sem resposta. */
  private launch(client: Place, from: Point, failedIds: string[]): void {
    const server = failedIds.length < MAX_ATTEMPTS ? pickServer(this.servers, client, failedIds) : undefined;
    if (!server) {
      this.counts.refused += 1;
      return;
    }
    const to = this.place(server);
    server.connections += 1;
    this.trips.push({
      client,
      server,
      from,
      failedIds,
      phase: 'flying',
      startedAt: this.clock,
      endsAt: this.clock + 650 + (Math.hypot(to.x - from.x, to.y - from.y) / this.width) * 1500,
    });
  }

  /** Passa a conexão à próxima fase. Devolve false quando ela terminou. */
  private advance(trip: Trip): boolean {
    const {server} = trip;
    if (trip.phase === 'flying') {
      trip.startedAt = this.clock;
      trip.phase = server.up ? 'connected' : 'waiting';
      trip.endsAt = this.clock + (server.up ? 1800 + Math.random() * 2600 : SILENCE);
      this.pulses.push({...this.place(server), startedAt: this.clock, failed: !server.up});
      if (server.up) {
        this.counts.answered += 1;
        this.counts.rerouted += trip.failedIds.length ? 1 : 0;
      }
      return true;
    }
    server.connections = Math.max(0, server.connections - 1);
    if (trip.phase === 'waiting') {
      this.launch(trip.client, this.place(server), [...trip.failedIds, server.id]);
    }
    return false;
  }

  /** Coordenada geográfica em pixels do tamanho atual. */
  private place(place: Place): Point {
    const {x, y} = project(place);
    return {x: x * this.width, y: y * this.height};
  }

  /** A terra não muda entre quadros: fica pronta fora da tela, e cada quadro só a copia. */
  private drawLand(): void {
    const context = this.land.getContext('2d')!;
    const cell = this.width / landDots.columns;
    const cellHeight = this.height / landDots.rows.length;
    context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    context.fillStyle = this.palette.land;
    context.beginPath();
    landDots.rows.forEach((runs, row) => {
      for (const [start, count] of runs) {
        for (let column = start; column < start + count; column += 1) {
          const x = (column + 0.5) * cell;
          const y = (row + 0.5) * cellHeight;
          context.moveTo(x + cell * 0.3, y);
          context.arc(x, y, cell * 0.3, 0, Math.PI * 2);
        }
      }
    });
    context.fill();
  }

  /** Um quadro completo, na ordem de empilhamento. */
  private draw(): void {
    const {context} = this;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (!this.width) {
      return;
    }
    // Na carga, o mapa se revela de oeste para leste.
    const reveal = this.still ? 1 : Math.min(1, this.clock / REVEAL);
    const eased = 1 - (1 - reveal) ** 3;
    const visible = Math.max(1, Math.round(this.canvas.width * eased));
    context.drawImage(this.land, 0, 0, visible, this.canvas.height, 0, 0, visible, this.canvas.height);
    context.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    this.drawClients(eased);
    if (this.still) {
      this.drawStill();
      return;
    }
    this.trips.forEach((trip) => this.drawTrip(trip));
    this.pulses.forEach((pulse) => this.drawPulse(pulse));
  }

  /** Cidades de onde partem as conexões; surgem junto com a terra. */
  private drawClients(eased: number): void {
    this.context.fillStyle = this.palette.client;
    for (const client of CLIENTS) {
      const point = this.place(client);
      if (point.x <= this.width * eased) {
        this.fillDot(point, Math.max(1.6, this.width / 620));
      }
    }
  }

  /** Movimento reduzido: em vez de tráfego, o destino atual de cada cliente. */
  private drawStill(): void {
    for (const client of CLIENTS) {
      const server = pickServer(this.servers, client, []);
      if (server) {
        this.strokeArc(this.place(client), this.place(server), 0, 1, this.palette.traffic, 0.75);
      }
    }
  }

  /** Cada fase tem um traço: rastro em voo, alerta à espera, linha que se apaga quando conectada. */
  private drawTrip(trip: Trip): void {
    const to = this.place(trip.server);
    const progress = Math.min(1, (this.clock - trip.startedAt) / (trip.endsAt - trip.startedAt));
    if (trip.phase === 'waiting') {
      this.strokeArc(trip.from, to, 0, 1, this.palette.alert, 0.8);
      return;
    }
    if (trip.phase === 'connected') {
      this.strokeArc(trip.from, to, 0, 1, this.palette.traffic, 0.35 * (1 - progress));
      return;
    }
    const retried = trip.failedIds.length > 0;
    this.strokeArc(trip.from, to, 0, progress, this.palette.traffic, retried ? 0.45 : 0.25);
    this.strokeArc(trip.from, to, Math.max(0, progress - 0.2), progress, this.palette.traffic, 1, retried ? 2.8 : 1.8);
    this.context.fillStyle = this.palette.traffic;
    this.fillDot(arcPoint(trip.from, to, progress), retried ? 3.6 : 2.5);
  }

  /** Ponto cheio na cor corrente. */
  private fillDot(point: Point, radius: number): void {
    this.context.beginPath();
    this.context.arc(point.x, point.y, radius, 0, Math.PI * 2);
    this.context.fill();
  }

  /** Trecho [start, end] de uma curva, aproximado por segmentos. */
  private strokeArc(from: Point, to: Point, start: number, end: number, color: string, alpha: number, width = 1.1): void {
    const {context} = this;
    const steps = Math.max(2, Math.ceil((end - start) * 28));
    context.globalAlpha = alpha;
    context.strokeStyle = color;
    context.lineWidth = width;
    context.beginPath();
    for (let index = 0; index <= steps; index += 1) {
      const {x, y} = arcPoint(from, to, start + ((end - start) * index) / steps);
      if (index) {
        context.lineTo(x, y);
      } else {
        context.moveTo(x, y);
      }
    }
    context.stroke();
    context.globalAlpha = 1;
  }

  /** Falha abre um anel maior, para ser notada mesmo sem distinguir a cor. */
  private drawPulse(pulse: Pulse): void {
    const age = (this.clock - pulse.startedAt) / PULSE_LIFE;
    this.context.globalAlpha = 1 - age;
    this.context.strokeStyle = pulse.failed ? this.palette.alert : this.palette.traffic;
    this.context.lineWidth = 1.5;
    this.context.beginPath();
    this.context.arc(pulse.x, pulse.y, 9 + age * (pulse.failed ? 26 : 14), 0, Math.PI * 2);
    this.context.stroke();
    this.context.globalAlpha = 1;
  }
}
