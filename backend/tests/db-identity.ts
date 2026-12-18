/**
 * Test database identity check and test-reset role setup (docs/seller-portal.md section 4.1, "Test database identity
 * check", revisions 9 to 12). Run by tests/globalSetup.ts before anything touches the test database.
 *
 * Every step must pass. Any error, timeout or unexpected value throws, and nothing is created or granted: the role is
 * created and granted only after steps 1 to 5 and the deployment-role checks have all passed.
 *
 * Fail closed: DATABASE_URL must be set and reachable (the application cluster must be identified), and the test
 * connection must not be a superuser (step 1 review, 2026-12-18).
 *
 * What this proves: the test database is on a dedicated test cluster that is not the application's cluster, reached
 * through a Unix socket, a loopback address, or a host the owner configured. It does NOT prove the server runs on this
 * machine (a port forward could lead elsewhere) or that a private address belongs to Docker Compose.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import pg from 'pg';
import { parse as parseConnectionString } from 'pg-connection-string';

export class TestDatabaseRefused extends Error {
  constructor(message: string) {
    super(`Test database setup refused: ${message}. Nothing was created or granted.`);
    this.name = 'TestDatabaseRefused';
  }
}
const refuse = (message: string): never => { throw new TestDatabaseRefused(message); };

/** The only role allowed to truncate the stock ledger (migration 0006). Created here and nowhere else. */
export const TEST_RESET_ROLE = 'kova_test_reset';
/** Fixed deployment role names from backend/db/roles.sql. A cluster that has them is not a test cluster. */
export const DEPLOYMENT_ROLES = ['kova_owner', 'kova_app'] as const;
const BUILTIN_DATABASES = ['postgres', 'template0', 'template1'];

// ---------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

const privateNets = new BlockList();
privateNets.addSubnet('10.0.0.0', 8, 'ipv4');
privateNets.addSubnet('172.16.0.0', 12, 'ipv4');
privateNets.addSubnet('192.168.0.0', 16, 'ipv4');
privateNets.addSubnet('fc00::', 7, 'ipv6');

/** IPv4-mapped IPv6 (::ffff:127.0.0.1) becomes plain IPv4; anything that is not an IP address gives null. */
export function normalizeIp(raw: string): { address: string; family: 'ipv4' | 'ipv6' } | null {
  let address = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (mapped) address = mapped[1];
  const v = isIP(address);
  if (v === 4) return { address, family: 'ipv4' };
  if (v === 6) return { address, family: 'ipv6' };
  return null;
}

export function isLoopback(raw: string) {
  const ip = normalizeIp(raw);
  return ip !== null && loopback.check(ip.address, ip.family);
}

export function isPrivateOrLoopback(raw: string) {
  const ip = normalizeIp(raw);
  return ip !== null && (loopback.check(ip.address, ip.family) || privateNets.check(ip.address, ip.family));
}

// ---------------------------------------------------------------------------
// Step 1: parse
// ---------------------------------------------------------------------------

export type TestTarget = { host: string; isSocket: boolean; port: number; database: string };

/**
 * Read TEST_DATABASE_URL with pg-connection-string, the parser pg itself uses, so the check and the real pool read it
 * the same way. Exactly one host, a database name, a port (default 5432). No host list, no hostaddr, and a host query
 * parameter must agree with the URL host.
 */
export function parseTestUrl(url: string): TestTarget {
  let u: URL;
  try { u = new URL(url); } catch { return refuse('TEST_DATABASE_URL is not a valid URL'); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) refuse(`TEST_DATABASE_URL must use postgresql://, not ${u.protocol}`);
  if (u.searchParams.has('hostaddr')) refuse('TEST_DATABASE_URL must not use a hostaddr parameter');
  const urlHost = decodeURIComponent(u.hostname);
  const queryHost = u.searchParams.get('host');
  if (queryHost !== null && urlHost !== '' && queryHost !== urlHost) {
    refuse(`TEST_DATABASE_URL host "${urlHost}" and its host parameter "${queryHost}" disagree`);
  }
  const cfg = parseConnectionString(url);
  const host = cfg.host ?? '';
  if (!host) refuse('TEST_DATABASE_URL has no host');
  if (host.includes(',')) refuse('TEST_DATABASE_URL must name exactly one host');
  if (host !== (queryHost ?? urlHost)) refuse('TEST_DATABASE_URL host could not be read consistently');
  if (!cfg.database) refuse('TEST_DATABASE_URL has no database name');
  const port = cfg.port ? Number(cfg.port) : 5432;
  if (!Number.isInteger(port) || port < 1 || port > 65535) refuse(`TEST_DATABASE_URL port "${cfg.port}" is not valid`);
  return { host, isSocket: host.startsWith('/'), port, database: cfg.database as string };
}

// ---------------------------------------------------------------------------
// Step 2: classify the host, before connecting
// ---------------------------------------------------------------------------

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

/** TEST_DB_ALLOWED_HOSTS: empty by default; at most 5 single DNS labels (no dots, so no domains, IPs or ports). */
export function parseAllowedHosts(raw: string | undefined): string[] {
  if (raw === undefined || raw.trim() === '') return [];
  const entries = raw.split(',').map((e) => e.trim());
  if (entries.length > 5) refuse('TEST_DB_ALLOWED_HOSTS may list at most 5 names');
  for (const e of entries) {
    if (!LABEL.test(e)) {
      refuse(`TEST_DB_ALLOWED_HOSTS entry "${e}" must be a single name of letters, digits and hyphens (a Compose service name), with no dots, IP address, port or wildcard`);
    }
  }
  return entries;
}

export type Lookup = (host: string) => Promise<string[]>;
export const systemLookup: Lookup = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

export async function classifyHost(target: TestTarget, allowed: string[], lookup: Lookup): Promise<void> {
  if (target.isSocket) return; // a socket file is on this machine
  const literal = normalizeIp(target.host);
  if (literal) {
    if (!isLoopback(target.host)) refuse(`host ${target.host} is not a loopback address`);
    return;
  }
  const name = target.host.toLowerCase();
  const isLocalhost = name === 'localhost';
  if (!isLocalhost && !allowed.includes(name)) {
    refuse(`host "${target.host}" is not localhost, a loopback address, a socket, or a name in TEST_DB_ALLOWED_HOSTS`);
  }
  let addresses: string[];
  try { addresses = await lookup(name); } catch (e) { return refuse(`could not resolve host "${target.host}" (${(e as Error).message})`); }
  if (addresses.length === 0) refuse(`host "${target.host}" resolved to no address`);
  const ok = isLocalhost ? isLoopback : isPrivateOrLoopback;
  const bad = addresses.filter((a) => !ok(a));
  if (bad.length) {
    refuse(`host "${target.host}" resolves to ${bad.join(', ')}, which is not ${isLocalhost ? 'loopback' : 'private or loopback'}`);
  }
}

// ---------------------------------------------------------------------------
// Steps 3 to 5 and the deployment-role checks, on the same connection that will create and grant the role
// ---------------------------------------------------------------------------

export type Queryable = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

export type ServerFacts = {
  currentDatabase: string;
  serverAddr: string | null;
  serverPort: number | null;
  systemIdentifier: string;
  databases: string[];
  currentUser: string;
  superuser: boolean;
  deploymentRolesPresent: string[];
  memberOfDeploymentRole: boolean;
};

export async function readServerFacts(c: Queryable): Promise<ServerFacts> {
  const { rows: [r] } = await c.query(`
    SELECT current_database() AS db, host(inet_server_addr()) AS addr, inet_server_port() AS port,
           (SELECT system_identifier::text FROM pg_control_system()) AS sysid, current_user AS usr,
           (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS superuser`);
  const { rows: dbs } = await c.query('SELECT datname FROM pg_database ORDER BY datname');
  const { rows: roles } = await c.query('SELECT rolname FROM pg_roles WHERE rolname = ANY($1) ORDER BY rolname', [DEPLOYMENT_ROLES]);
  const present = roles.map((x) => String(x.rolname));
  let member = false;
  for (const role of present) {
    const { rows: [m] } = await c.query(`SELECT pg_has_role(current_user, $1, 'MEMBER') AS m`, [role]);
    if (m.m) member = true;
  }
  return {
    currentDatabase: String(r.db),
    serverAddr: r.addr === null ? null : String(r.addr),
    serverPort: r.port === null ? null : Number(r.port),
    systemIdentifier: String(r.sysid),
    databases: dbs.map((x) => String(x.datname)),
    currentUser: String(r.usr),
    superuser: r.superuser === true,
    deploymentRolesPresent: present,
    memberOfDeploymentRole: member,
  };
}

/** Steps 3 and 5 plus the deployment-role checks. Step 4 needs the application cluster too (checkSameCluster). */
export function checkServerFacts(target: TestTarget, f: ServerFacts): void {
  const where = `${target.isSocket ? target.host : `${target.host}:${target.port}`} (server reports ${f.serverAddr ?? 'socket'}:${f.serverPort ?? '-'})`;
  if (f.currentDatabase !== target.database) {
    refuse(`connected to database "${f.currentDatabase}" but TEST_DATABASE_URL names "${target.database}" at ${where}`);
  }
  if (target.isSocket) {
    if (f.serverAddr !== null) refuse(`TEST_DATABASE_URL is a socket but the server reports a TCP address at ${where}`);
  } else {
    if (f.serverAddr === null) refuse(`TEST_DATABASE_URL is TCP but the server reports a socket connection at ${where}`);
    if (!isPrivateOrLoopback(f.serverAddr as string)) refuse(`server address ${f.serverAddr} is not loopback or private at ${where}`);
  }
  const allowed = new Set([target.database, ...BUILTIN_DATABASES]);
  const extra = f.databases.filter((d) => !allowed.has(d));
  if (extra.length) {
    refuse(`the test cluster must hold only "${target.database}" and the built-in databases, but it also holds ${extra.join(', ')} (a shared cluster)`);
  }
  if (f.superuser) {
    refuse(`the test connection role ${f.currentUser} is a superuser; tests must use an ordinary role (the postgres-test service creates one)`);
  }
  if ((DEPLOYMENT_ROLES as readonly string[]).includes(f.currentUser)) refuse(`the test connection uses the deployment role ${f.currentUser}`);
  if (f.deploymentRolesPresent.length) {
    refuse(`the cluster has deployment role(s) ${f.deploymentRolesPresent.join(', ')}, so it is not a test cluster`);
  }
  if (f.memberOfDeploymentRole) refuse('the test connection role is a member of a deployment role');
}

/** Step 4: roles are cluster-wide, so the test cluster must not be the application's cluster, whatever the names. */
export function checkSameCluster(test: { systemIdentifier: string; database: string }, app: { systemIdentifier: string; database: string } | null): void {
  // Fail closed: without the application cluster's identity nothing proves the clusters differ
  if (app === null) refuse('the application cluster could not be identified (DATABASE_URL is not set)');
  if (app && test.systemIdentifier === app.systemIdentifier) {
    refuse(`the test database ("${test.database}") is on the same PostgreSQL cluster as DATABASE_URL ("${app.database}"), system identifier ${test.systemIdentifier}; tests need their own cluster (the postgres-test service on port 5433)`);
  }
}

export function checkEnvironment(env: NodeJS.ProcessEnv): void {
  if (env.NODE_ENV !== 'test') refuse(`NODE_ENV is "${env.NODE_ENV ?? ''}", not "test"`);
  if (env.DEPLOY_ENV !== undefined && env.DEPLOY_ENV !== 'test') refuse(`DEPLOY_ENV is "${env.DEPLOY_ENV}", not "test"`);
}

// ---------------------------------------------------------------------------
// The whole check, then the role
// ---------------------------------------------------------------------------

export type Connect = (url: string) => Promise<Queryable & { end: () => Promise<void> }>;

/** Connect, waiting up to waitMs for a server that is still starting (e.g. a container that just came up). */
export function connectWithRetry(waitMs = 30_000): Connect {
  return async (url) => {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
      try {
        await client.connect();
        await client.query("SET statement_timeout = '10s'");
        return client;
      } catch (e) {
        await client.end().catch(() => {});
        // Still starting: refused or reset by Docker's port proxy, cut off during the image's init restart, or
        // "the database system is starting up" (57P03). Anything else (wrong password, unknown database) fails at once.
        const { code, message } = e as { code?: string; message?: string };
        const retryable = code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === '57P03'
          || /Connection terminated unexpectedly/.test(message ?? '');
        if (!retryable || Date.now() > deadline) throw e;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  };
}

export type CheckOptions = {
  testUrl: string;
  appUrl: string | undefined;
  env: NodeJS.ProcessEnv;
  lookup?: Lookup;
  connect?: Connect;
};

/**
 * Run every check, then create the test-reset role if missing and grant it to the test connection's role. Returns
 * the facts it checked. Throws TestDatabaseRefused (or a connection error) before creating or granting anything.
 */
export async function verifyAndPrepareTestDatabase(opts: CheckOptions): Promise<ServerFacts> {
  const lookup = opts.lookup ?? systemLookup;
  const connect = opts.connect ?? connectWithRetry();
  checkEnvironment(opts.env);
  if (!opts.appUrl || opts.appUrl.trim() === '') {
    refuse('DATABASE_URL is not set, so the application cluster cannot be identified and nothing proves the test cluster is separate');
  }
  const target = parseTestUrl(opts.testUrl);
  await classifyHost(target, parseAllowedHosts(opts.env.TEST_DB_ALLOWED_HOSTS), lookup);

  const client = await connect(opts.testUrl);
  try {
    const facts = await readServerFacts(client);
    checkServerFacts(target, facts);

    let app: { systemIdentifier: string; database: string } | null = null;
    let appClient;
    try {
      appClient = await connect(opts.appUrl as string);
    } catch (e) {
      return refuse(`DATABASE_URL cannot be reached (${(e as Error).message}); a difference that cannot be proven counts as the same cluster`);
    }
    try {
      const { rows: [r] } = await appClient.query('SELECT (SELECT system_identifier::text FROM pg_control_system()) AS sysid, current_database() AS db');
      app = { systemIdentifier: String(r.sysid), database: String(r.db) };
    } finally {
      await appClient.end().catch(() => {});
    }
    checkSameCluster({ systemIdentifier: facts.systemIdentifier, database: facts.currentDatabase }, app);

    // Every check passed: only now create and grant the role
    await client.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${TEST_RESET_ROLE}') THEN CREATE ROLE ${TEST_RESET_ROLE} NOLOGIN; END IF;
    END $$`);
    const { rows: [m] } = await client.query(`SELECT pg_has_role(current_user, '${TEST_RESET_ROLE}', 'MEMBER') AS m, current_user AS u`);
    if (!m.m) await client.query(`GRANT ${TEST_RESET_ROLE} TO ${pg.escapeIdentifier(String(m.u))}`);
    return facts;
  } finally {
    await client.end().catch(() => {});
  }
}
