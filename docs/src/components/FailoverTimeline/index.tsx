// Código de página: linha do tempo do failover, animada em CSS quando entra na tela.

import {useEffect, useRef, useState, type CSSProperties, type ReactNode} from 'react';
import clsx from 'clsx';
import {translate} from '@docusaurus/Translate';

import styles from './styles.module.css';

/** Altura das duas faixas no desenho: servidor que cai em cima, o que assume embaixo. */
const TOP = 60;
const BOTTOM = 180;

/** Instantes, em unidades do desenho, da queda, da saída da rota, do conserto e da volta. */
const DOWN = 250;
const OUT = 550;
const FIXED = 800;
const BACK = 960;

/** Caminho de uma conexão que chega em `x`: direta em cima, desviada após tentar, ou direta embaixo. */
function connectionPath(x: number): string {
  if (x < DOWN || x > BACK) {
    return `M${x} 0V${TOP}`;
  }
  // Até a sonda concluir, a conexão bate no servidor morto antes de seguir.
  return x < OUT ? `M${x} 0V${TOP}l16 ${BOTTOM - TOP}` : `M${x} 0V${BOTTOM}`;
}

/** Conexões chegando ao longo do tempo e para onde cada uma vai. */
export default function FailoverTimeline(): ReactNode {
  const ref = useRef<SVGSVGElement>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setSeen(true);
          observer.disconnect();
        }
      },
      {threshold: 0.4},
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  const arrivals = Array.from({length: 27}, (_, index) => 30 + index * 42);
  return (
    <svg
      ref={ref}
      className={clsx(styles.timeline, seen && styles.seen)}
      viewBox="0 0 1160 200"
      role="img"
      aria-label={translate({
        id: 'timeline.alt',
        message:
          'Connections over time: they reach the first server, bounce to the second one when the first goes down, then go straight to the second until the first returns.',
      })}>
      <path className={styles.lane} d={`M0 ${TOP}H${DOWN}M${FIXED} ${TOP}H1160`} />
      <path className={styles.gap} d={`M${DOWN} ${TOP}H${FIXED}`} />
      <path className={styles.lane} d={`M0 ${BOTTOM}H1160`} />
      <path className={styles.cross} d={`M${DOWN - 11} ${TOP - 11}l22 22m0-22l-22 22`} />
      {arrivals.map((x) => (
        <g key={x} className={styles.arrival} style={{'--delay': `${(x / 1160) * 3.2}s`} as CSSProperties}>
          <path className={styles.route} pathLength={1} d={connectionPath(x)} />
          <circle
            className={styles.landing}
            cx={x >= DOWN && x < OUT ? x + 16 : x}
            cy={x < DOWN || x > BACK ? TOP : BOTTOM}
            r={6}
          />
        </g>
      ))}
    </svg>
  );
}
