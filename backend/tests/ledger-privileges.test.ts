/**
 * Ledger privilege startup check (seller portal 4.1 control 2; gate S3 revision 8 and 9 parts). Stubbed answers for
 * every condition, then real runs: as the test connection, and as temporary, randomly named roles that are dropped.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { pool } from '../src/db/client.js';
import { assertLedgerPrivileges, ledgerPrivilegeProblems, TEST_RESET_ROLE, type RowQuery } from '../src/shared/ledgerPrivileges.js';

afterAll(() => pool.end());

type Answers = { owner?: string; me?: string; super?: boolean; ownerSuper?: boolean; canUpdate?: boolean; canDelete?: boolean; canTruncate?: boolean; ownerMember?: boolean; resetExists?: boolean; resetMember?: boolean; noTable?: boolean };

function stub(a: Answers): RowQuery {
  return async (text) => {
    if (text.includes('FROM pg_class')) return a.noTable ? [] : [{ name: 'inventory_movements', owner: a.owner ?? 'kova_owner' }];
    if (text.includes('has_table_privilege')) {
      return [{ me: a.me ?? 'kova_app', super: !!a.super, ownerSuper: !!a.ownerSuper, canUpdate: !!a.canUpdate, canDelete: !!a.canDelete,
        canTruncate: !!a.canTruncate, ownerMember: !!a.ownerMember, resetExists: !!a.resetExists }];
    }
    if (text.includes('AS member')) return [{ member: !!a.resetMember }];
    throw new Error(`unexpected query: ${text}`);
  };
}

describe('ledgerPrivilegeProblems (stubbed answers)', () => {
  it('a correct staging setup has no problems', async () => {
    expect(await ledgerPrivilegeProblems(stub({}))).toEqual([]);
  });

  it.each([
    [{ super: true }, 'database role kova_app is a superuser'],
    [{ ownerSuper: true }, 'the ledger owner role kova_owner is a superuser'],
    [{ me: 'kova_owner', ownerMember: true }, 'database role kova_owner owns inventory_movements'],
    [{ ownerMember: true }, 'database role kova_app is a member of kova_owner, which owns inventory_movements (SET ROLE path)'],
    [{ canUpdate: true }, 'database role kova_app has UPDATE on inventory_movements'],
    [{ canDelete: true }, 'database role kova_app has DELETE on inventory_movements'],
    [{ canTruncate: true }, 'database role kova_app has TRUNCATE on inventory_movements'],
    [{ resetExists: true }, `role ${TEST_RESET_ROLE} exists in this database cluster (test-only role)`],
  ] as [Answers, string][])('%o', async (answers, message) => {
    expect(await ledgerPrivilegeProblems(stub(answers))).toEqual([message]);
  });

  it('membership of the test-reset role is reported too', async () => {
    expect(await ledgerPrivilegeProblems(stub({ resetExists: true, resetMember: true }))).toEqual([
      `role ${TEST_RESET_ROLE} exists in this database cluster (test-only role)`,
      `database role kova_app is a member of ${TEST_RESET_ROLE}`,
    ]);
  });

  it('a missing ledger table is a problem', async () => {
    expect(await ledgerPrivilegeProblems(stub({ noTable: true }))).toEqual(['table inventory_movements not found']);
  });
});

describe('assertLedgerPrivileges', () => {
  it('runs only in staging and production', async () => {
    const never: RowQuery = async () => { throw new Error('must not query'); };
    await assertLedgerPrivileges('development', never);
    await assertLedgerPrivileges('test', never);
    await expect(assertLedgerPrivileges('staging', stub({ canTruncate: true }))).rejects.toThrow(/Refusing to start.*\n.*TRUNCATE/);
    await expect(assertLedgerPrivileges('production', stub({ super: true }))).rejects.toThrow(/superuser/);
    await assertLedgerPrivileges('production', stub({}));
  });
});

describe('real runs', () => {
  const q = (c: { query: (t: string, v?: unknown[]) => Promise<pg.QueryResult> }): RowQuery => (t, v) => c.query(t, v).then((r) => r.rows);

  it('the test connection is refused: it owns the ledger, and the test-reset role exists and is granted to it', async () => {
    const problems = await ledgerPrivilegeProblems(q(pool));
    const { rows } = await pool.query('SELECT current_user AS me');
    expect(problems).toContain(`database role ${rows[0].me} owns inventory_movements`);
    expect(problems).toContain(`role ${TEST_RESET_ROLE} exists in this database cluster (test-only role)`);
    expect(problems).toContain(`database role ${rows[0].me} is a member of ${TEST_RESET_ROLE}`);
    expect(problems.some((p) => p.includes('superuser'))).toBe(false);
  });

  it('a temporary application role with SELECT and INSERT only passes; UPDATE, DELETE, TRUNCATE or a reset-role membership fail', async () => {
    const tag = randomBytes(4).toString('hex');
    const app = `kova_tmp_app_${tag}`;
    const reset = `kova_tmp_reset_${tag}`; // stands in for the test-reset role, which always exists in the test cluster
    const password = randomBytes(12).toString('hex');
    await pool.query(`CREATE ROLE ${app} LOGIN PASSWORD '${password}'`);
    let client: pg.Client | undefined;
    try {
      await pool.query(`GRANT USAGE ON SCHEMA public TO ${app}`);
      await pool.query(`GRANT SELECT, INSERT ON inventory_movements TO ${app}`);
      const url = new URL(process.env.DATABASE_URL!);
      url.username = app;
      url.password = password;
      url.search = '';
      client = new pg.Client({ connectionString: url.toString() });
      await client.connect();
      const check = () => ledgerPrivilegeProblems(q(client!), 'inventory_movements', reset);
      expect(await check()).toEqual([]);
      for (const priv of ['UPDATE', 'DELETE', 'TRUNCATE']) {
        await pool.query(`GRANT ${priv} ON inventory_movements TO ${app}`);
        expect(await check()).toEqual([`database role ${app} has ${priv} on inventory_movements`]);
        await pool.query(`REVOKE ${priv} ON inventory_movements FROM ${app}`);
      }
      await pool.query(`CREATE ROLE ${reset} NOLOGIN`);
      expect(await check()).toEqual([`role ${reset} exists in this database cluster (test-only role)`]);
      await pool.query(`GRANT ${reset} TO ${app}`);
      expect(await check()).toEqual([
        `role ${reset} exists in this database cluster (test-only role)`,
        `database role ${app} is a member of ${reset}`,
      ]);
    } finally {
      await client?.end().catch(() => {});
      await pool.query(`REVOKE ALL ON inventory_movements FROM ${app}`).catch(() => {});
      await pool.query(`REVOKE USAGE ON SCHEMA public FROM ${app}`).catch(() => {});
      await pool.query(`DROP ROLE IF EXISTS ${reset}`).catch(() => {});
      await pool.query(`DROP ROLE IF EXISTS ${app}`);
    }
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM pg_roles WHERE rolname IN ($1, $2)`, [app, reset]);
    expect(rows[0].n).toBe(0);
  });
});
