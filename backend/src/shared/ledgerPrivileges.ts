/**
 * Ledger privilege startup check (seller portal 4.1, control 2). Staging and production only: development and test do
 * not run it. The API refuses to start if the database role it connects as could change or remove ledger rows, or
 * could reach the role that owns the ledger.
 */

/** Runs one query and returns its rows. A pg Pool or Client works (`(t, v) => pool.query(t, v).then(r => r.rows)`). */
export type RowQuery = (text: string, values?: unknown[]) => Promise<Record<string, unknown>[]>;

export const LEDGER_TABLE = 'inventory_movements';
export const TEST_RESET_ROLE = 'kova_test_reset';

/**
 * Every reason the current role is unsafe; empty means safe. `table` and `resetRole` are parameters only so tests can
 * run the real queries against temporary objects; startup uses the defaults.
 */
export async function ledgerPrivilegeProblems(query: RowQuery, table = LEDGER_TABLE, resetRole = TEST_RESET_ROLE): Promise<string[]> {
  const problems: string[] = [];
  const [t] = await query(
    `SELECT c.oid::regclass::text AS name, pg_get_userbyid(c.relowner) AS owner
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relname = $1 AND n.nspname = ANY (current_schemas(false)) LIMIT 1`, [table]);
  if (!t) return [`table ${table} not found`];
  const owner = String(t.owner);
  const [me] = await query(
    `SELECT current_user AS me,
            (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS super,
            (SELECT rolsuper FROM pg_roles WHERE rolname = $2) AS "ownerSuper",
            has_table_privilege(current_user, $1::regclass, 'UPDATE') AS "canUpdate",
            has_table_privilege(current_user, $1::regclass, 'DELETE') AS "canDelete",
            has_table_privilege(current_user, $1::regclass, 'TRUNCATE') AS "canTruncate",
            pg_has_role(current_user, $2, 'MEMBER') AS "ownerMember",
            EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $3) AS "resetExists"`,
    [String(t.name), owner, resetRole]);
  if (me.super) problems.push(`database role ${me.me} is a superuser`);
  if (me.ownerSuper) problems.push(`the ledger owner role ${owner} is a superuser`);
  if (me.me === owner) problems.push(`database role ${me.me} owns ${table}`);
  else if (me.ownerMember) problems.push(`database role ${me.me} is a member of ${owner}, which owns ${table} (SET ROLE path)`);
  for (const [k, priv] of [['canUpdate', 'UPDATE'], ['canDelete', 'DELETE'], ['canTruncate', 'TRUNCATE']] as const) {
    if (me[k]) problems.push(`database role ${me.me} has ${priv} on ${table}`);
  }
  if (me.resetExists) {
    problems.push(`role ${resetRole} exists in this database cluster (test-only role)`);
    const [m] = await query(`SELECT pg_has_role(current_user, $1, 'MEMBER') AS member`, [resetRole]);
    if (m?.member) problems.push(`database role ${me.me} is a member of ${resetRole}`);
  }
  return problems;
}

/** Startup: refuses to start in staging and production when any problem is found. Does nothing elsewhere. */
export async function assertLedgerPrivileges(deployEnv: string, query: RowQuery): Promise<void> {
  if (deployEnv !== 'staging' && deployEnv !== 'production') return;
  const problems = await ledgerPrivilegeProblems(query);
  if (problems.length) {
    throw new Error(`Refusing to start: the ledger is not protected (seller portal 4.1). Apply backend/db/roles.sql.\n  - ${problems.join('\n  - ')}`);
  }
}
