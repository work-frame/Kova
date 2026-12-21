/**
 * Gate S3, test-database safety (docs/seller-portal.md section 4.1, revisions 9 to 12):
 * the test database identity check, the test-reset role setup, where the role name may appear, and the
 * staging-like privileges from backend/db/roles.sql.
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { pool } from '../src/db/client.js';
import {
  TestDatabaseRefused, checkEnvironment, checkSameCluster, checkServerFacts, classifyHost, parseAllowedHosts,
  parseTestUrl, verifyAndPrepareTestDatabase, type Connect, type Lookup, type ServerFacts, type TestTarget,
} from './db-identity.js';

afterAll(() => pool.end());

const refused = (fn: () => unknown, pattern?: RegExp) => {
  let err: unknown;
  try { fn(); } catch (e) { err = e; }
  expect(err).toBeInstanceOf(TestDatabaseRefused);
  if (pattern) expect((err as Error).message).toMatch(pattern);
};
const refusedAsync = async (p: Promise<unknown>, pattern?: RegExp) => {
  let err: unknown;
  try { await p; } catch (e) { err = e; }
  expect(err).toBeInstanceOf(TestDatabaseRefused);
  if (pattern) expect((err as Error).message).toMatch(pattern);
};

describe('step 1: parse TEST_DATABASE_URL', () => {
  it('reads host, port and database the way pg does', () => {
    expect(parseTestUrl('postgresql://kova:kova@localhost:5433/kova_test?schema=public'))
      .toEqual({ host: 'localhost', isSocket: false, port: 5433, database: 'kova_test' });
    expect(parseTestUrl('postgresql://kova@127.0.0.1/kova_test')).toMatchObject({ port: 5432 });
    expect(parseTestUrl('postgresql:///kova_test?host=/var/run/postgresql'))
      .toEqual({ host: '/var/run/postgresql', isSocket: true, port: 5432, database: 'kova_test' });
  });

  it('refuses a host list, hostaddr, a disagreeing host parameter, no database and a non-postgres URL', () => {
    refused(() => parseTestUrl('postgresql://kova@a,b:5432/kova_test'), /exactly one host/);
    refused(() => parseTestUrl('postgresql://kova@localhost/kova_test?hostaddr=10.0.0.9'), /hostaddr/);
    refused(() => parseTestUrl('postgresql://kova@localhost/kova_test?host=db.example.com'), /disagree/);
    refused(() => parseTestUrl('postgresql://kova@localhost'), /no database/);
    refused(() => parseTestUrl('mysql://kova@localhost/kova_test'), /postgresql/);
    refused(() => parseTestUrl('not a url'), /not a valid URL/);
  });
});

describe('step 2: classify the host before connecting', () => {
  const tcp = (host: string): TestTarget => ({ host, isSocket: false, port: 5433, database: 'kova_test' });
  const dns = (map: Record<string, string[] | Error>): Lookup => async (h) => {
    const r = map[h];
    if (r instanceof Error) throw r;
    return r ?? [];
  };

  it('validates TEST_DB_ALLOWED_HOSTS (empty by default; single labels only; at most 5)', () => {
    expect(parseAllowedHosts(undefined)).toEqual([]);
    expect(parseAllowedHosts('')).toEqual([]);
    expect(parseAllowedHosts('postgres-test, db')).toEqual(['postgres-test', 'db']);
    for (const bad of ['db.example.com', '10.0.0.5', 'postgres:5432', '*', 'a,,b', '-db', 'Db']) {
      refused(() => parseAllowedHosts(bad), /TEST_DB_ALLOWED_HOSTS/);
    }
    refused(() => parseAllowedHosts('a,b,c,d,e,f'), /at most 5/);
  });

  it('accepts a socket and loopback literals, including IPv4-mapped IPv6', async () => {
    await classifyHost({ host: '/var/run/postgresql', isSocket: true, port: 5432, database: 'kova_test' }, [], dns({}));
    for (const ip of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1']) await classifyHost(tcp(ip), [], dns({}));
  });

  it('refuses a public or private literal IP (only loopback literals are accepted)', async () => {
    await refusedAsync(classifyHost(tcp('8.8.8.8'), [], dns({})), /not a loopback/);
    await refusedAsync(classifyHost(tcp('172.18.0.2'), [], dns({})), /not a loopback/);
  });

  it('accepts localhost only when every address is loopback', async () => {
    await classifyHost(tcp('localhost'), [], dns({ localhost: ['127.0.0.1'] }));
    await classifyHost(tcp('localhost'), [], dns({ localhost: ['::1', '127.0.0.1'] }));
    await refusedAsync(classifyHost(tcp('localhost'), [], dns({ localhost: ['203.0.113.5'] })), /not loopback/);
    await refusedAsync(classifyHost(tcp('localhost'), [], dns({ localhost: ['127.0.0.1', '10.0.0.4'] })), /not loopback/);
  });

  it('with the default empty list, a Compose name is refused; a configured one must resolve to private addresses only', async () => {
    await refusedAsync(classifyHost(tcp('postgres'), [], dns({ postgres: ['172.18.0.2'] })), /TEST_DB_ALLOWED_HOSTS/);
    await classifyHost(tcp('postgres-test'), ['postgres-test'], dns({ 'postgres-test': ['172.18.0.2'] }));
    await refusedAsync(classifyHost(tcp('postgres-test'), ['postgres-test'], dns({ 'postgres-test': ['198.51.100.7'] })), /private or loopback/);
    await refusedAsync(classifyHost(tcp('postgres-test'), ['postgres-test'], dns({ 'postgres-test': ['172.18.0.2', '198.51.100.7'] })), /198\.51\.100\.7/);
    await refusedAsync(classifyHost(tcp('postgres-test'), ['postgres-test'], dns({ 'postgres-test': [] })), /no address/);
    await refusedAsync(classifyHost(tcp('postgres-test'), ['postgres-test'], dns({ 'postgres-test': new Error('ENOTFOUND') })), /could not resolve/);
    await refusedAsync(classifyHost(tcp('db.example.com'), [], dns({})), /not localhost/);
  });
});

describe('steps 3 to 5 and the deployment-role checks', () => {
  const target: TestTarget = { host: 'localhost', isSocket: false, port: 5433, database: 'kova_test' };
  const facts = (over: Partial<ServerFacts> = {}): ServerFacts => ({
    currentDatabase: 'kova_test', serverAddr: '127.0.0.1', serverPort: 5433, systemIdentifier: '111',
    databases: ['kova_test', 'postgres', 'template0', 'template1'], currentUser: 'kova', superuser: false,
    deploymentRolesPresent: [], memberOfDeploymentRole: false, ...over,
  });

  it('passes the normal setups: loopback, a socket, and Docker (private container address, container port)', () => {
    checkServerFacts(target, facts());
    checkServerFacts(target, facts({ serverAddr: '172.18.0.2', serverPort: 5432 })); // Docker publishes 5433 -> 5432
    checkServerFacts(target, facts({ serverAddr: '::ffff:127.0.0.1' }));
    checkServerFacts({ ...target, host: '/var/run/postgresql', isSocket: true }, facts({ serverAddr: null, serverPort: null }));
  });

  it('refuses the wrong database, a socket/TCP mismatch, a public server address, extra databases and deployment roles', () => {
    refused(() => checkServerFacts(target, facts({ currentDatabase: 'kova' })), /names "kova_test"/);
    refused(() => checkServerFacts({ ...target, host: '/tmp', isSocket: true }, facts()), /socket but the server reports a TCP/);
    refused(() => checkServerFacts(target, facts({ serverAddr: null })), /TCP but the server reports a socket/);
    refused(() => checkServerFacts(target, facts({ serverAddr: '198.51.100.7' })), /not loopback or private/);
    refused(() => checkServerFacts(target, facts({ databases: ['kova', 'kova_test', 'postgres', 'template0', 'template1'] })), /also holds kova/);
    refused(() => checkServerFacts(target, facts({ deploymentRolesPresent: ['kova_app'] })), /deployment role/);
    refused(() => checkServerFacts(target, facts({ currentUser: 'kova_owner' })), /deployment role kova_owner/);
    refused(() => checkServerFacts(target, facts({ memberOfDeploymentRole: true })), /member of a deployment role/);
    refused(() => checkServerFacts(target, facts({ superuser: true })), /is a superuser/);
  });

  it('step 4 compares clusters, not database names', () => {
    // same cluster, different names: refused (roles are cluster-wide)
    refused(() => checkSameCluster({ systemIdentifier: '111', database: 'kova_test' }, { systemIdentifier: '111', database: 'kova' }), /same PostgreSQL cluster/);
    // a physical copy keeps the identifier: refused too (a safe false positive)
    refused(() => checkSameCluster({ systemIdentifier: '222', database: 'kova_test' }, { systemIdentifier: '222', database: 'kova_test' }), /same PostgreSQL cluster/);
    // different clusters, same database name: this rule passes (the other rules still apply)
    checkSameCluster({ systemIdentifier: '111', database: 'kova' }, { systemIdentifier: '999', database: 'kova' });
    // the application cluster unknown: refused (fail closed)
    refused(() => checkSameCluster({ systemIdentifier: '111', database: 'kova_test' }, null), /could not be identified/);
  });

  it('requires NODE_ENV test and DEPLOY_ENV unset or test', () => {
    checkEnvironment({ NODE_ENV: 'test' });
    checkEnvironment({ NODE_ENV: 'test', DEPLOY_ENV: 'test' });
    refused(() => checkEnvironment({ NODE_ENV: 'development' }), /NODE_ENV/);
    refused(() => checkEnvironment({ NODE_ENV: 'test', DEPLOY_ENV: 'production' }), /DEPLOY_ENV/);
  });
});

describe('a failed check creates nothing; a passing one creates and grants the role', () => {
  /** A fake server that answers the check's queries and records every statement it receives */
  function fakeServer(over: Partial<{ sysid: string; dbs: string[]; addr: string | null; roles: string[]; member: boolean; appSysid: string; appDown: boolean; superuser: boolean }> = {}) {
    const o = { sysid: '111', dbs: ['kova_test', 'postgres', 'template0', 'template1'], addr: '127.0.0.1', roles: [] as string[], member: false, appSysid: '999', appDown: false, superuser: false, ...over };
    const statements: string[] = [];
    const connect: Connect = async (url) => {
      if (url.includes('/kova_app_db') && o.appDown) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ENOTRETRY' });
      const isApp = url.includes('/kova_app_db');
      return {
        end: async () => {},
        query: async (text: string) => {
          statements.push(text);
          if (/current_database\(\) AS db, host/.test(text)) return { rows: [{ db: 'kova_test', addr: o.addr, port: 5433, sysid: o.sysid, usr: 'kova', superuser: o.superuser }] };
          if (/FROM pg_database/.test(text)) return { rows: o.dbs.map((datname) => ({ datname })) };
          if (/FROM pg_roles WHERE rolname = ANY/.test(text)) return { rows: o.roles.map((rolname) => ({ rolname })) };
          if (/pg_has_role\(current_user, \$1/.test(text)) return { rows: [{ m: false }] };
          if (isApp && /system_identifier/.test(text)) return { rows: [{ sysid: o.appSysid, db: 'kova_app_db' }] };
          if (/pg_has_role\(current_user, 'kova_test_reset'/.test(text)) return { rows: [{ m: o.member, u: 'kova' }] };
          return { rows: [] };
        },
      };
    };
    return { connect, statements };
  }
  const APP_URL = 'postgresql://kova@localhost:5432/kova_app_db';
  const run = (server: ReturnType<typeof fakeServer>, testUrl = 'postgresql://kova@localhost:5433/kova_test', env: NodeJS.ProcessEnv = { NODE_ENV: 'test' }, appUrl: string | undefined = APP_URL) =>
    verifyAndPrepareTestDatabase({ testUrl, appUrl, env, connect: server.connect, lookup: async () => ['127.0.0.1'] });
  const wrote = (statements: string[]) => statements.some((q) => /CREATE ROLE|GRANT/.test(q));

  const failures: [string, () => ReturnType<typeof fakeServer>, string?, NodeJS.ProcessEnv?, (string | undefined)?][] = [
    ['DATABASE_URL missing', () => fakeServer(), undefined, undefined, ''],
    ['test connection is a superuser', () => fakeServer({ superuser: true })],
    ['environment', () => fakeServer(), undefined, { NODE_ENV: 'development' }],
    ['URL', () => fakeServer(), 'postgresql://kova@a,b/kova_test'],
    ['host', () => fakeServer(), 'postgresql://kova@db.example.com/kova_test'],
    ['server address', () => fakeServer({ addr: '198.51.100.7' })],
    ['extra database', () => fakeServer({ dbs: ['kova', 'kova_test', 'postgres', 'template0', 'template1'] })],
    ['deployment role present', () => fakeServer({ roles: ['kova_owner'] })],
    ['same cluster as DATABASE_URL', () => fakeServer({ appSysid: '111' })],
    ['DATABASE_URL unreachable', () => fakeServer({ appDown: true })],
  ];
  for (const [name, make, url, env, appUrl] of failures) {
    it(`refuses at "${name}" and sends no CREATE ROLE or GRANT`, async () => {
      const server = make();
      await refusedAsync(run(server, url, env, appUrl ?? APP_URL));
      expect(wrote(server.statements)).toBe(false);
    });
  }

  it('refuses when DATABASE_URL is not set at all, before connecting to anything', async () => {
    const server = fakeServer();
    await refusedAsync(
      verifyAndPrepareTestDatabase({ testUrl: 'postgresql://kova@localhost:5433/kova_test', appUrl: undefined, env: { NODE_ENV: 'test' }, connect: server.connect, lookup: async () => ['127.0.0.1'] }),
      /DATABASE_URL is not set/);
    expect(server.statements).toEqual([]);
  });

  it('the real test connection is not a superuser', async () => {
    const { rows: [r] } = await pool.query('SELECT rolsuper FROM pg_roles WHERE rolname = current_user');
    expect(r.rolsuper).toBe(false);
  });

  it('when every check passes, creates the role if missing and grants it if the connection role is not a member', async () => {
    const server = fakeServer({ member: false });
    await run(server);
    const create = server.statements.findIndex((q) => /CREATE ROLE kova_test_reset NOLOGIN/.test(q));
    const grant = server.statements.findIndex((q) => /^GRANT kova_test_reset TO "kova"$/.test(q));
    expect(create).toBeGreaterThan(0);
    expect(grant).toBeGreaterThan(create);
  });

  it('the configured test database passes the real check', async () => {
    const facts = await verifyAndPrepareTestDatabase({
      testUrl: process.env.TEST_DATABASE_URL!, appUrl: process.env.KOVA_APP_DATABASE_URL || undefined, env: { NODE_ENV: 'test' },
    });
    expect(facts.currentDatabase).toBe(parseTestUrl(process.env.TEST_DATABASE_URL!).database);
  });

  it('a run pointed at the development cluster is refused and leaves no test-reset role or membership there', async () => {
    const appUrl = process.env.KOVA_APP_DATABASE_URL;
    if (!appUrl) return; // no application database configured: nothing to point at
    await refusedAsync(verifyAndPrepareTestDatabase({ testUrl: appUrl, appUrl, env: { NODE_ENV: 'test' } }));
    const c = new pg.Client(appUrl);
    await c.connect();
    try {
      const { rows } = await c.query("SELECT rolname FROM pg_roles WHERE rolname = 'kova_test_reset'");
      expect(rows).toEqual([]);
    } finally {
      await c.end();
    }
  });
});

describe('where the test-reset role name may appear', () => {
  const backend = process.cwd();
  const repo = join(backend, '..');
  function walk(dir: string, out: string[] = []) {
    for (const name of readdirSync(dir)) {
      if (['node_modules', 'dist', '.git', 'coverage'].includes(name)) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p, out);
      else out.push(p);
    }
    return out;
  }
  const NAME = 'kova_test_reset';

  it('is created and granted only by the test setup; migrations and the startup check only check it; roles.sql, other src and deployment files never mention it', () => {
    const files = [...walk(backend), join(repo, 'docker-compose.yml')];
    const mentions = files.filter((f) => readFileSync(f, 'utf8').includes(NAME)).map((f) => relative(repo, f)).sort();
    expect(mentions).toEqual([
      'backend/drizzle/0006_seller_portal.sql', // the TRUNCATE backstop checks membership; it never creates or grants
      'backend/src/shared/ledgerPrivileges.ts', // seller step 2: staging and production startup refuse if it exists (4.1)
      'backend/tests/db-identity.ts', // the only place that creates and grants it
      'backend/tests/seller-schema.test.ts', // tests the backstop with a temporary role, rolled back
      'backend/tests/test-db-safety.test.ts', // this test
    ]);
    const migration = readFileSync(join(backend, 'drizzle/0006_seller_portal.sql'), 'utf8');
    expect(migration).not.toMatch(/CREATE\s+ROLE|GRANT\s+kova_test_reset/i);
    const startupCheck = readFileSync(join(backend, 'src/shared/ledgerPrivileges.ts'), 'utf8');
    expect(startupCheck).not.toMatch(/CREATE\s+ROLE|GRANT\s|DROP\s+ROLE/i);
    for (const f of walk(join(backend, 'drizzle'))) {
      if (!f.endsWith('0006_seller_portal.sql')) expect(readFileSync(f, 'utf8')).not.toContain(NAME);
    }
  });
});

describe('staging-like privileges from backend/db/roles.sql (control 1 in 4.1)', () => {
  /** The grant section of roles.sql, with the role names replaced (the psql \gexec parts create roles and are skipped) */
  function grantStatements(owner: string, app: string) {
    const text = readFileSync(join(process.cwd(), 'db/roles.sql'), 'utf8');
    const section = text.slice(text.indexOf('-- @grants-begin'), text.indexOf('-- @grants-end'));
    return section.split('\n').filter((l) => l.trim() && !l.trim().startsWith('--')).join('\n')
      .replaceAll(':"owner_role"', `"${owner}"`).replaceAll(':"app_role"', `"${app}"`)
      .split(';').map((x) => x.trim()).filter(Boolean);
  }

  it('the application role can read and add ledger rows but never update, delete or truncate them, and cannot become the owner', async () => {
    const suffix = randomUUID().slice(0, 8);
    const owner = `kova_s3_owner_${suffix}`;
    const app = `kova_s3_app_${suffix}`;
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(`CREATE ROLE "${owner}" NOLOGIN`);
      await c.query(`CREATE ROLE "${app}" NOLOGIN NOINHERIT`);
      // The test connection is an ordinary role: it needs membership to set default privileges for the owner role
      // and to SET ROLE to the app role (all rolled back below)
      await c.query(`GRANT "${owner}", "${app}" TO CURRENT_USER`);
      for (const stmt of grantStatements(owner, app)) await c.query(stmt);
      const priv = async (table: string, p: string) =>
        (await c.query('SELECT has_table_privilege($1, $2, $3) AS ok', [app, table, p])).rows[0].ok as boolean;
      expect(await priv('inventory_movements', 'SELECT')).toBe(true);
      expect(await priv('inventory_movements', 'INSERT')).toBe(true);
      for (const p of ['UPDATE', 'DELETE', 'TRUNCATE']) expect(await priv('inventory_movements', p), p).toBe(false);
      for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect(await priv('products', p), p).toBe(true);
      expect(await priv('products', 'TRUNCATE')).toBe(false);
      expect((await c.query("SELECT pg_has_role($1, $2, 'MEMBER') AS m", [app, owner])).rows[0].m).toBe(false);
      // and PostgreSQL itself refuses, before any trigger runs
      await c.query(`SET LOCAL ROLE "${app}"`);
      for (const q of ['UPDATE inventory_movements SET note = NULL', 'DELETE FROM inventory_movements', 'TRUNCATE inventory_movements']) {
        await c.query('SAVEPOINT p');
        let code: string | undefined;
        try { await c.query(q); } catch (e) { code = (e as { code?: string }).code; }
        expect(code, q).toBe('42501');
        await c.query('ROLLBACK TO SAVEPOINT p');
      }
    } finally {
      await c.query('ROLLBACK').catch(() => {}); // also removes the temporary roles
      c.release();
    }
    expect((await pool.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname IN ($1, $2)', [owner, app])).rows[0].n).toBe(0);
  });
});
