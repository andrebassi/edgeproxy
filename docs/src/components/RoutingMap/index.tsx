// Código de página: mapa interativo da home, executado no navegador.

import {useEffect, useRef, useState, type ReactNode} from 'react';
import clsx from 'clsx';
import {translate} from '@docusaurus/Translate';
import {useColorMode} from '@docusaurus/theme-common';

import {RoutingEngine, type Snapshot} from './engine';
import {HEALTHY_THRESHOLD, UNHEALTHY_THRESHOLD, createServers, project, type Server} from './routing';
import styles from './styles.module.css';

/** Nome da cidade no idioma da página; ids estáticos porque o Docusaurus os extrai do código. */
export function cityName(id: string): string {
  const names: Record<string, string> = {
    gru: 'São Paulo',
    iad: translate({id: 'city.iad', message: 'Virginia'}),
    lax: 'Los Angeles',
    fra: 'Frankfurt',
    sin: translate({id: 'city.sin', message: 'Singapore'}),
    nrt: translate({id: 'city.nrt', message: 'Tokyo'}),
    syd: 'Sydney',
  };
  return names[id];
}

/** Frase que narra o que o proxy está fazendo com o último servidor mexido. */
function describe({servers, focusedId}: Snapshot): string {
  if (servers.every((server) => !server.up)) {
    return translate({id: 'map.status.allDown', message: 'Every server is down. There is nobody left to answer.'});
  }
  const server = servers.find((candidate) => candidate.id === focusedId);
  if (!server) {
    return translate({id: 'map.status.idle', message: 'Click a server to take it down.'});
  }
  const city = cityName(server.id);
  if (!server.up && server.inRotation) {
    return translate(
      {
        id: 'map.status.failing',
        message: '{city} went down. Failed probes: {probes} of {limit}. Until then, connections are retried on the next server.',
      },
      {city, probes: server.probes, limit: UNHEALTHY_THRESHOLD},
    );
  }
  if (!server.up) {
    return translate(
      {id: 'map.status.out', message: '{city} is out of rotation. New connections go straight to the others.'},
      {city},
    );
  }
  if (!server.inRotation) {
    return translate(
      {id: 'map.status.recovering', message: '{city} is back up. Good probes: {probes} of {limit}.'},
      {city, probes: server.probes, limit: HEALTHY_THRESHOLD},
    );
  }
  return translate({id: 'map.status.back', message: '{city} is in rotation again.'}, {city});
}

/** Alvo clicável sobre o mapa: liga e desliga um servidor. */
function ServerButton({server, onToggle}: {server: Server; onToggle: (id: string) => void}) {
  const {x, y} = project(server);
  const city = cityName(server.id);
  const label = server.up
    ? translate({id: 'map.takeDown', message: 'Take down {city}'}, {city})
    : translate({id: 'map.bringBack', message: 'Bring {city} back'}, {city});
  return (
    <button
      type="button"
      className={clsx(styles.server, !server.up && styles.down, !server.inRotation && styles.out)}
      style={{left: `${x * 100}%`, top: `${y * 100}%`}}
      aria-label={label}
      title={label}
      onClick={() => onToggle(server.id)}>
      <span className={styles.marker} />
      <span className={styles.city}>{city}</span>
    </button>
  );
}

/** Mapa com tráfego simulado e servidores que o visitante derruba. */
export default function RoutingMap(): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const engineRef = useRef<RoutingEngine | null>(null);
  const [paused, setPaused] = useState(false);
  const [visible, setVisible] = useState(true);
  const [still, setStill] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot>(() => ({
    servers: createServers(),
    answered: 0,
    rerouted: 0,
    refused: 0,
  }));
  const {colorMode} = useColorMode();

  useEffect(() => {
    const canvas = canvasRef.current!;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const engine = new RoutingEngine(canvas, reduced, setSnapshot);
    engineRef.current = engine;
    setStill(reduced);

    const resize = new ResizeObserver(() => engine.refresh());
    resize.observe(canvas);
    // Fora da tela ou em outra aba, a cena para: não gasta bateria de quem está lendo.
    const intersection = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    intersection.observe(canvas);
    return () => {
      engine.pause();
      resize.disconnect();
      intersection.disconnect();
    };
  }, []);

  useEffect(() => {
    // O atributo de tema muda no mesmo ciclo; o quadro seguinte já lê as cores novas.
    const frame = requestAnimationFrame(() => engineRef.current?.refresh());
    return () => cancelAnimationFrame(frame);
  }, [colorMode]);

  useEffect(() => {
    if (visible && !paused) {
      engineRef.current?.play();
    } else {
      engineRef.current?.pause();
    }
  }, [visible, paused]);

  /** Clicar com a cena pausada a retoma, senão o clique pareceria não ter efeito. */
  const toggle = (id: string) => {
    setPaused(false);
    engineRef.current?.toggleByUser(id);
  };

  return (
    <div className={styles.map}>
      <div className={styles.console}>
        <p className={styles.status} role="status">
          {describe(snapshot)}
        </p>
        {!still && (
          <dl className={styles.counts}>
            <div>
              <dt>{translate({id: 'map.answered', message: 'answered'})}</dt>
              <dd>{snapshot.answered}</dd>
            </div>
            <div>
              <dt>{translate({id: 'map.rerouted', message: 'moved to another server'})}</dt>
              <dd>{snapshot.rerouted}</dd>
            </div>
            <div>
              <dt>{translate({id: 'map.refused', message: 'left without an answer'})}</dt>
              <dd>{snapshot.refused}</dd>
            </div>
          </dl>
        )}
        {!still && (
          <button type="button" className={styles.pause} onClick={() => setPaused(!paused)}>
            {paused
              ? translate({id: 'map.play', message: 'Play'})
              : translate({id: 'map.pause', message: 'Pause'})}
          </button>
        )}
      </div>
      <div className={styles.stage}>
        <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />
        {snapshot.servers.map((server) => (
          <ServerButton key={server.id} server={server} onToggle={toggle} />
        ))}
      </div>
      <p className={styles.caption}>
        {translate({
          id: 'map.caption',
          message: "Simulation of the proxy's own routing rules, about 5 times faster than real time.",
        })}
      </p>
    </div>
  );
}
