// Código de página: ranking interativo da home, executado no navegador.

import {useState, type ReactNode} from 'react';
import clsx from 'clsx';
import {translate} from '@docusaurus/Translate';

import {cityName} from '../RoutingMap';
import {createServers, geoScore, score, type Place, type Server} from '../RoutingMap/routing';
import styles from './styles.module.css';

/** Conexões simultâneas fixas, desiguais de propósito para a carga decidir os empates. */
const CONNECTIONS: Record<string, number> = {gru: 6, iad: 3, lax: 7, fra: 4, sin: 2, nrt: 5, syd: 1};

/** Clientes à escolha: um com servidor no país, um só na região, e assim por diante. */
function clientOptions(): {label: string; client: Place}[] {
  const at = {city: '', lon: 0, lat: 0};
  return [
    {label: translate({id: 'country.br', message: 'Brazil'}), client: {...at, country: 'BR', region: 'sa'}},
    {label: translate({id: 'country.us', message: 'United States'}), client: {...at, country: 'US', region: 'us'}},
    {label: 'Portugal', client: {...at, country: 'PT', region: 'eu'}},
    {label: translate({id: 'country.kr', message: 'South Korea'}), client: {...at, country: 'KR', region: 'ap'}},
  ];
}

/** Motivo da faixa geográfica, em palavras. */
function reason(server: Server, client: Place): string {
  const tier = geoScore(server, client);
  if (tier === 0) {
    return translate({id: 'ranking.sameCountry', message: 'same country'});
  }
  return tier === 1
    ? translate({id: 'ranking.sameRegion', message: 'same region'})
    : translate({id: 'ranking.elsewhere', message: 'another region'});
}

/** Lista que se reordena conforme o país do cliente e os servidores drenados. */
export default function ServerRanking(): ReactNode {
  const options = clientOptions();
  const [selected, setSelected] = useState(0);
  const [drainedIds, setDrainedIds] = useState<string[]>([]);
  const {client} = options[selected];

  const servers = createServers().map((server) => ({
    ...server,
    connections: CONNECTIONS[server.id],
    inRotation: !drainedIds.includes(server.id),
  }));
  // Fora da rota vai para o fim; entre os demais, menor pontuação primeiro.
  const order = [...servers]
    .sort((a, b) => Number(b.inRotation) - Number(a.inRotation) || score(a, client) - score(b, client))
    .map((server) => server.id);

  /** Tira da rota ou devolve, como o `healthy` do routing.db. */
  const toggle = (id: string) =>
    setDrainedIds(drainedIds.includes(id) ? drainedIds.filter((drained) => drained !== id) : [...drainedIds, id]);

  return (
    <div>
      <fieldset className={styles.clients}>
        <legend>{translate({id: 'ranking.legend', message: 'A client connects from'})}</legend>
        {options.map((option, index) => (
          <button
            key={option.client.country}
            type="button"
            className={styles.client}
            aria-pressed={index === selected}
            onClick={() => setSelected(index)}>
            {option.label}
          </button>
        ))}
      </fieldset>
      <ul className={styles.list} style={{height: `calc(${servers.length} * var(--row))`}}>
        {servers.map((server) => {
          const rank = order.indexOf(server.id);
          const first = rank === 0 && server.inRotation;
          return (
            <li
              key={server.id}
              className={clsx(styles.row, first && styles.first, !server.inRotation && styles.drained)}
              style={{transform: `translateY(calc(${rank} * var(--row)))`}}>
              <span className={styles.name}>{cityName(server.id)}</span>
              <span className={styles.reason}>
                {server.inRotation
                  ? reason(server, client)
                  : translate({id: 'ranking.drained', message: 'out of rotation'})}
              </span>
              <span className={styles.score}>{server.inRotation ? score(server, client).toFixed(1) : ''}</span>
              <button type="button" className={styles.toggle} onClick={() => toggle(server.id)}>
                {server.inRotation
                  ? translate({id: 'ranking.drain', message: 'Drain'})
                  : translate({id: 'ranking.restore', message: 'Restore'})}
                <span className={styles.hidden}> {cityName(server.id)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
