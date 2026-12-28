// Código de página: home do site, renderizada no build e hidratada no navegador.

import type {ReactNode} from 'react';
import Link from '@docusaurus/Link';
import Translate, {translate} from '@docusaurus/Translate';
import CodeBlock from '@theme/CodeBlock';
import Heading from '@theme/Heading';
import Layout from '@theme/Layout';

import FailoverTimeline from '../components/FailoverTimeline';
import RoutingMap from '../components/RoutingMap';
import ServerRanking from '../components/ServerRanking';
import styles from './index.module.css';

/** O menor arranjo útil: dois servidores no mesmo país. */
const QUICK_START = `sqlite3 routing.db "INSERT INTO backends
  (id, app, region, country, wg_ip, port, healthy, weight, soft_limit, hard_limit) VALUES
  ('vps-a', 'web', 'sa', 'BR', '10.50.1.1', 8080, 1, 1, 100, 200),
  ('vps-b', 'web', 'sa', 'BR', '10.50.1.2', 8080, 1, 1, 100, 200);"

EDGEPROXY_REGION=sa ./edge-proxy`;

/** Abertura: a promessa e, logo abaixo, a prova que o visitante mesmo faz. */
function Hero() {
  return (
    <header className={styles.hero}>
      <div className={styles.pitch}>
        <Heading as="h1" className={styles.headline}>
          <span>
            <Translate id="home.headline.first">Your traffic gets there.</Translate>
          </span>{' '}
          <span>
            <Translate id="home.headline.second">Even when a server goes down.</Translate>
          </span>
        </Heading>
        <div className={styles.lead}>
          <p>
            <Translate id="home.lead">
              edgeProxy is a TCP proxy written in Rust. It sends each connection to the closest server with room, and
              moves on when that server stops answering.
            </Translate>
          </p>
          <div className={styles.actions}>
            <Link className={styles.primary} to="/docs/getting-started">
              <Translate id="home.getStarted">Get started</Translate>
            </Link>
            <Link className={styles.secondary} to="https://github.com/andrebassi/edgeproxy">
              <Translate id="home.github">View on GitHub</Translate>
            </Link>
          </div>
        </div>
      </div>
      <RoutingMap />
    </header>
  );
}

/** Como a escolha é feita, com a conta à vista. */
function Choice() {
  return (
    <section className={styles.choice}>
      <div>
        <Heading as="h2">
          <Translate id="home.choice.title">Closest first, then whoever has room</Translate>
        </Heading>
        <p>
          <Translate id="home.choice.geo">
            A server in the client's own country wins. If there is none, one in the same region. Distance is worth so
            much more than load that a busy local server still beats an idle one across the ocean.
          </Translate>
        </p>
        <p>
          <Translate id="home.choice.load">
            Between servers at the same distance, the one with fewer open connections answers. The lowest score wins.
            Change the client, drain a server, and watch the order change.
          </Translate>
        </p>
        <Link to="/docs/internals/load-balancer">
          <Translate id="home.choice.link">How the score is calculated</Translate>
        </Link>
      </div>
      <ServerRanking />
    </section>
  );
}

/** O failover em três momentos, sem esconder o que ele não cobre. */
function Failover() {
  const moments = [
    {
      title: translate({id: 'home.failover.first.title', message: 'The first 15 seconds'}),
      text: translate({
        id: 'home.failover.first.text',
        message:
          'Nobody has noticed the failure yet. A connection that gets no answer is tried on the next server, after 3 seconds at most.',
      }),
    },
    {
      title: translate({id: 'home.failover.out.title', message: 'After three failed probes'}),
      text: translate({
        id: 'home.failover.out.text',
        message: 'The server leaves the list. New connections go straight to the others, with no waiting.',
      }),
    },
    {
      title: translate({id: 'home.failover.back.title', message: 'When it comes back'}),
      text: translate({
        id: 'home.failover.back.text',
        message:
          'Two good probes, about 10 seconds, put it back in the list. Clients that moved stay where their session is.',
      }),
    },
  ];
  return (
    <section className={styles.failover}>
      <div className={styles.inner}>
        <Heading as="h2">
          <Translate id="home.failover.title">What happens when a server dies</Translate>
        </Heading>
        <FailoverTimeline />
        <div className={styles.moments}>
          {moments.map((moment) => (
            <div key={moment.title}>
              <Heading as="h3">{moment.title}</Heading>
              <p>{moment.text}</p>
            </div>
          ))}
        </div>
        <p className={styles.limit}>
          <Translate id="home.failover.limit">
            Connections already open on the failed server do drop: the client reconnects and lands on a healthy one.
          </Translate>{' '}
          <Link to="/docs/internals/failover#limits">
            <Translate id="home.failover.link">Know the limits</Translate>
          </Link>
        </p>
      </div>
    </section>
  );
}

/** Do banco vazio ao proxy no ar. */
function QuickStart() {
  return (
    <section className={styles.quickStart}>
      <div>
        <Heading as="h2">
          <Translate id="home.start.title">Put it in front of two servers</Translate>
        </Heading>
        <p>
          <Translate id="home.start.text">
            Servers live in a SQLite table that the proxy rereads every 5 seconds. Add, drain or remove one without
            restarting. Failover is already on.
          </Translate>
        </p>
        <Link to="/docs/internals/failover#example-two-servers">
          <Translate id="home.start.link">See the full example</Translate>
        </Link>
      </div>
      <CodeBlock language="bash">{QUICK_START}</CodeBlock>
    </section>
  );
}

/** Portas de entrada da documentação. */
function Guides() {
  const guides = [
    {
      to: '/docs/architecture',
      title: translate({id: 'home.guides.architecture', message: 'Architecture'}),
      text: translate({
        id: 'home.guides.architecture.text',
        message: 'How the pieces fit together, and why the balancer is a pure function.',
      }),
    },
    {
      to: '/docs/configuration',
      title: translate({id: 'home.guides.configuration', message: 'Configuration'}),
      text: translate({
        id: 'home.guides.configuration.text',
        message: 'Every environment variable: TLS, internal DNS, health checks.',
      }),
    },
    {
      to: '/docs/deployment/docker',
      title: 'Docker',
      text: translate({
        id: 'home.guides.docker.text',
        message: 'Three regions and nine servers on your own machine.',
      }),
    },
    {
      to: '/docs/wireguard',
      title: 'WireGuard',
      text: translate({
        id: 'home.guides.wireguard.text',
        message: 'The encrypted network between the proxy and servers in other datacenters.',
      }),
    },
  ];
  return (
    <section className={styles.guides}>
      <Heading as="h2">
        <Translate id="home.guides.title">Keep reading</Translate>
      </Heading>
      <ul>
        {guides.map((guide) => (
          <li key={guide.to}>
            <Link to={guide.to}>{guide.title}</Link>
            <p>{guide.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Página inicial. */
export default function Home(): ReactNode {
  return (
    <Layout
      title={translate({id: 'home.title', message: 'TCP proxy with failover'})}
      description={translate({
        id: 'home.description',
        message:
          'TCP proxy in Rust that sends each connection to the closest healthy server and moves on when one goes down.',
      })}>
      <Hero />
      <main>
        <Choice />
        <Failover />
        <QuickStart />
        <Guides />
      </main>
    </Layout>
  );
}
