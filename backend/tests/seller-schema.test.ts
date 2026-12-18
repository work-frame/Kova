/**
 * Seller portal database rules from migration 0006 (docs/seller-portal.md revision 13):
 * gate S1 (database part): owner check (5.3a), D8 triggers including both orders of arrival (5.1 rule 7),
 * composite keys, products never move store, ledger rows belong to the variant's store;
 * gate S3 (ledger part): reason directions (7.3a), append-only, RESTRICT keys, the TRUNCATE backstop (4.1).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type pg from 'pg';
import { pool } from '../src/db/client.js';
import { makeOrder } from './fixtures.js';
import { insertStore, makeUser, resetDatabase } from './helpers.js';

afterAll(() => pool.end());
beforeEach(() => resetDatabase());

type Pg = pg.PoolClient;

/** Run fn on its own connection; whatever happens, roll back anything left open and release it. */
async function withClient<T>(fn: (c: Pg) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    return await fn(c);
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    c.release();
  }
}

/** The error a promise rejects with (fails the test if it resolves) */
async function rejection(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try { await p; } catch (e) { return e as { code?: string; message: string }; }
  throw new Error('expected a database error');
}

/** Wait until a backend is waiting on a lock (used to prove the second transaction really blocked). */
async function waitUntilBlocked(pid: number) {
  for (let i = 0; i < 100; i++) {
    const { rows } = await pool.query("SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1", [pid]);
    if (rows[0]?.wait_event_type === 'Lock') return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`backend ${pid} never blocked on a lock`);
}

const pidOf = async (c: Pg) => (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number;

const storeValues = (userId: string, slug: string) => ({
  userId, storeName: slug, slug, contactEmail: `${slug}@stores.test`, contactPhone: '+234 803 000 0000',
  businessCity: 'Ikeja', businessState: 'Lagos',
});

async function store(slug = `s-${randomUUID().slice(0, 8)}`) {
  const owner = await makeUser();
  return { owner, store: await insertStore(storeValues(owner.id, slug)) };
}

async function product(sellerId: string, slug = `p-${randomUUID().slice(0, 8)}`) {
  const { rows: [cat] } = await pool.query("INSERT INTO categories (slug, name) VALUES ($1, $1) RETURNING id", [`c-${randomUUID().slice(0, 8)}`]);
  const { rows: [p] } = await pool.query(
    `INSERT INTO products (seller_id, category_id, slug, name, subtitle, description) VALUES ($1, $2, $3, $3, 's', 'd') RETURNING id`,
    [sellerId, cat.id, slug]);
  return p.id as string;
}

async function variant(productId: string, stock = 5, extra: { colorId?: string; sizeId?: string } = {}) {
  const { rows: [v] } = await pool.query(
    'INSERT INTO product_variants (product_id, sku, price_kobo, stock, color_id, size_id) VALUES ($1, $2, 100000, $3, $4, $5) RETURNING id',
    [productId, `SKU-${randomUUID().slice(0, 8)}`, stock, extra.colorId ?? null, extra.sizeId ?? null]);
  return v.id as string;
}

const insertStoreSql = `INSERT INTO sellers (user_id, store_name, slug, contact_email, contact_phone, business_city, business_state, sku_prefix)
  VALUES ($1, $2, $2, 'x@stores.test', '+234', 'Ikeja', 'Lagos', $3) RETURNING id`;

describe('S1: exactly one owner per store, and it is sellers.user_id (5.3a)', () => {
  it('refuses at commit a store inserted with no owner member', async () => {
    const u = await makeUser();
    const err = await rejection(pool.query(insertStoreSql, [u.id, 'no-owner', 'NOOWN']));
    expect(err.code).toBe('23514');
    expect(err.message).toMatch(/exactly one OWNER member/);
    expect((await pool.query("SELECT 1 FROM sellers WHERE slug = 'no-owner'")).rowCount).toBe(0);
  });

  it('refuses at commit a store whose only OWNER member is a different user', async () => {
    const [u, other] = [await makeUser(), await makeUser()];
    const err = await rejection(withClient(async (c) => {
      await c.query('BEGIN');
      const { rows: [st] } = await c.query(insertStoreSql, [u.id, 'wrong-owner', 'WRONG']);
      await c.query("INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'OWNER')", [st.id, other.id]);
      await c.query('COMMIT');
    }));
    expect(err.code).toBe('23514');
    expect(err.message).toMatch(/not sellers.user_id/);
  });

  it('allows the store and then its owner member in one transaction', async () => {
    const u = await makeUser();
    await withClient(async (c) => {
      await c.query('BEGIN');
      const { rows: [st] } = await c.query(insertStoreSql, [u.id, 'good-store', 'GOOD']);
      await c.query("INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'OWNER')", [st.id, u.id]);
      await c.query('COMMIT');
    });
    expect((await pool.query("SELECT 1 FROM sellers WHERE slug = 'good-store'")).rowCount).toBe(1);
  });

  it('refuses a member inserted before its store (ordinary foreign key, at once)', async () => {
    const u = await makeUser();
    const err = await rejection(pool.query("INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'OWNER')", [randomUUID(), u.id]));
    expect(err.code).toBe('23503');
  });

  it('refuses at commit deleting the owner member', async () => {
    const { store: st } = await store();
    const err = await rejection(pool.query("DELETE FROM seller_members WHERE seller_id = $1 AND role = 'OWNER'", [st.id]));
    expect(err.code).toBe('23514');
  });

  it('refuses a second OWNER at once (partial unique index)', async () => {
    const { store: st } = await store();
    const u = await makeUser();
    const err = await rejection(pool.query("INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'OWNER')", [st.id, u.id]));
    expect(err.code).toBe('23505');
  });

  it('refuses at commit changing sellers.user_id alone', async () => {
    const { store: st } = await store();
    const u = await makeUser();
    const err = await rejection(pool.query('UPDATE sellers SET user_id = $2 WHERE id = $1', [st.id, u.id]));
    expect(err.code).toBe('23514');
  });

  describe('member UPDATE cases', () => {
    it('promoting a second member to OWNER is refused at once', async () => {
      const { store: st } = await store();
      const m = await makeUser();
      await pool.query("INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'MANAGER')", [st.id, m.id]);
      const err = await rejection(pool.query("UPDATE seller_members SET role = 'OWNER' WHERE user_id = $1", [m.id]));
      expect(err.code).toBe('23505');
    });

    it('demoting the owner alone is refused at commit', async () => {
      const { store: st, owner } = await store();
      const err = await rejection(pool.query("UPDATE seller_members SET role = 'MANAGER' WHERE seller_id = $1 AND user_id = $2", [st.id, owner.id]));
      expect(err.code).toBe('23514');
    });

    it("moving the owner's row to another store is refused", async () => {
      const a = await store();
      const b = await store();
      // b already has an OWNER, so the move is refused at once by the index (or at commit by the trigger)
      const err = await rejection(pool.query('UPDATE seller_members SET seller_id = $2 WHERE user_id = $1', [a.owner.id, b.store.id]));
      expect(['23505', '23514']).toContain(err.code);
    });

    it("moving the owner's row to a store with no owner is refused at commit (both stores checked)", async () => {
      const a = await store();
      const u = await makeUser();
      const err = await rejection(withClient(async (c) => {
        await c.query('BEGIN');
        const { rows: [b] } = await c.query(insertStoreSql, [u.id, 'empty-store', 'EMPTY']);
        await c.query('UPDATE seller_members SET seller_id = $2 WHERE user_id = $1', [a.owner.id, b.id]);
        await c.query('COMMIT');
      }));
      expect(err.code).toBe('23514');
    });

    it('changing a MANAGER to STAFF and back commits', async () => {
      const { store: st } = await store();
      const m = await makeUser();
      await pool.query("INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'MANAGER')", [st.id, m.id]);
      await pool.query("UPDATE seller_members SET role = 'STAFF' WHERE user_id = $1", [m.id]);
      await pool.query("UPDATE seller_members SET role = 'MANAGER' WHERE user_id = $1", [m.id]);
      expect((await pool.query('SELECT role FROM seller_members WHERE user_id = $1', [m.id])).rows[0].role).toBe('MANAGER');
    });

    it('a correct owner transfer commits; the same transfer without changing sellers.user_id is refused', async () => {
      const { store: st, owner: a } = await store();
      const b = await makeUser();
      await pool.query("INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'MANAGER')", [st.id, b.id]);
      const transfer = (withUserId: boolean) => withClient(async (c) => {
        await c.query('BEGIN');
        await c.query("UPDATE seller_members SET role = 'MANAGER' WHERE user_id = $1", [a.id]);
        await c.query("UPDATE seller_members SET role = 'OWNER' WHERE user_id = $1", [b.id]);
        if (withUserId) await c.query('UPDATE sellers SET user_id = $2 WHERE id = $1', [st.id, b.id]);
        await c.query('COMMIT');
      });
      const err = await rejection(transfer(false));
      expect(err.code).toBe('23514');
      await transfer(true);
      expect((await pool.query('SELECT user_id FROM sellers WHERE id = $1', [st.id])).rows[0].user_id).toBe(b.id);
    });
  });
});

describe('S1: ADMIN accounts are never store members (D8)', () => {
  it('refuses a member row for an ADMIN account', async () => {
    const { store: st } = await store();
    const admin = await makeUser({ role: 'ADMIN' });
    const err = await rejection(pool.query("INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'STAFF')", [st.id, admin.id]));
    expect(err.code).toBe('23514');
    expect(err.message).toMatch(/ADMIN accounts cannot be store members/);
  });

  it('refuses promoting a member to ADMIN', async () => {
    const { owner } = await store();
    const err = await rejection(pool.query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [owner.id]));
    expect(err.code).toBe('23514');
    expect(err.message).toMatch(/cannot become an ADMIN/);
  });

  it('refuses changing a member row user_id to an ADMIN account', async () => {
    const { store: st } = await store();
    const m = await makeUser();
    const admin = await makeUser({ role: 'ADMIN' });
    await pool.query("INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'STAFF')", [st.id, m.id]);
    const err = await rejection(pool.query('UPDATE seller_members SET user_id = $2 WHERE user_id = $1', [m.id, admin.id]));
    expect(err.code).toBe('23514');
  });

  it('an ADMIN who is not a member can still be updated, and a non-member can be promoted', async () => {
    const u = await makeUser();
    await pool.query("UPDATE users SET role = 'ADMIN' WHERE id = $1", [u.id]);
    await pool.query("UPDATE users SET first_name = 'Changed' WHERE id = $1", [u.id]);
    expect((await pool.query('SELECT role FROM users WHERE id = $1', [u.id])).rows[0].role).toBe('ADMIN');
  });

  describe('membership insert and promotion of the same user, both orders of arrival (5.1 rule 7)', () => {
    const memberInsert = "INSERT INTO seller_members (seller_id, user_id, role) VALUES ($1, $2, 'STAFF')";
    const promote = "UPDATE users SET role = 'ADMIN' WHERE id = $1";

    for (const firstEnds of ['COMMIT', 'ROLLBACK'] as const) {
      it(`membership first, then promotion; the membership transaction ends with ${firstEnds}`, async () => {
        const { store: st } = await store();
        const u = await makeUser();
        await withClient((first) => withClient(async (second) => {
          const secondPid = await pidOf(second);
          await first.query('BEGIN');
          await first.query(memberInsert, [st.id, u.id]); // its trigger now holds the user row FOR UPDATE
          const pending = second.query(promote, [u.id]).then(() => 'promoted', (e) => e as Error);
          await waitUntilBlocked(secondPid);
          await first.query(firstEnds);
          const outcome = await pending;
          if (firstEnds === 'COMMIT') {
            expect(outcome).toBeInstanceOf(Error);
            expect((outcome as Error).message).toMatch(/cannot become an ADMIN/);
          } else {
            expect(outcome).toBe('promoted');
          }
        }));
        const { rows: [r] } = await pool.query(
          'SELECT u.role, EXISTS (SELECT 1 FROM seller_members m WHERE m.user_id = u.id) AS member FROM users u WHERE u.id = $1', [u.id]);
        expect(r.role === 'ADMIN' && r.member).toBe(false);
        expect(r).toEqual(firstEnds === 'COMMIT' ? { role: 'CUSTOMER', member: true } : { role: 'ADMIN', member: false });
      });

      it(`promotion first, then membership; the promotion transaction ends with ${firstEnds}`, async () => {
        const { store: st } = await store();
        const u = await makeUser();
        await withClient((first) => withClient(async (second) => {
          const secondPid = await pidOf(second);
          await first.query('BEGIN');
          await first.query(promote, [u.id]); // the UPDATE holds the user row lock
          const pending = second.query(memberInsert, [st.id, u.id]).then(() => 'member', (e) => e as Error);
          await waitUntilBlocked(secondPid);
          await first.query(firstEnds);
          const outcome = await pending;
          if (firstEnds === 'COMMIT') {
            expect(outcome).toBeInstanceOf(Error);
            expect((outcome as Error).message).toMatch(/ADMIN accounts cannot be store members/);
          } else {
            expect(outcome).toBe('member');
          }
        }));
        const { rows: [r] } = await pool.query(
          'SELECT u.role, EXISTS (SELECT 1 FROM seller_members m WHERE m.user_id = u.id) AS member FROM users u WHERE u.id = $1', [u.id]);
        expect(r.role === 'ADMIN' && r.member).toBe(false);
        expect(r).toEqual(firstEnds === 'COMMIT' ? { role: 'ADMIN', member: false } : { role: 'CUSTOMER', member: true });
      });
    }
  });
});

describe('S1: catalogue ownership', () => {
  it("refuses a variant or image that uses another product's colour or size", async () => {
    const { store: st } = await store();
    const [p1, p2] = [await product(st.id), await product(st.id)];
    const { rows: [color] } = await pool.query("INSERT INTO product_colors (product_id, code, name, hex) VALUES ($1, 'black', 'Black', '#000') RETURNING id", [p1]);
    const { rows: [size] } = await pool.query("INSERT INTO product_sizes (product_id, code, label) VALUES ($1, 'm', 'M') RETURNING id", [p1]);
    expect((await rejection(variant(p2, 1, { colorId: color.id }))).code).toBe('23503');
    expect((await rejection(variant(p2, 1, { sizeId: size.id }))).code).toBe('23503');
    const img = pool.query("INSERT INTO product_images (product_id, color_id, url, alt) VALUES ($1, $2, '/x.jpg', 'x')", [p2, color.id]);
    expect((await rejection(img)).code).toBe('23503');
    // the same colour and size on their own product are fine
    await variant(p1, 1, { colorId: color.id, sizeId: size.id });
    await pool.query("INSERT INTO product_images (product_id, color_id, url, alt) VALUES ($1, $2, '/x.jpg', 'x')", [p1, color.id]);
  });

  it('deleting a colour clears only color_id on its variants and images (ON DELETE SET NULL (color_id))', async () => {
    const { store: st } = await store();
    const p = await product(st.id);
    const { rows: [color] } = await pool.query("INSERT INTO product_colors (product_id, code, name, hex) VALUES ($1, 'red', 'Red', '#f00') RETURNING id", [p]);
    const v = await variant(p, 1, { colorId: color.id });
    await pool.query("INSERT INTO product_images (product_id, color_id, url, alt) VALUES ($1, $2, '/r.jpg', 'r')", [p, color.id]);
    await pool.query('DELETE FROM product_colors WHERE id = $1', [color.id]);
    expect((await pool.query('SELECT product_id, color_id FROM product_variants WHERE id = $1', [v])).rows[0]).toEqual({ product_id: p, color_id: null });
    expect((await pool.query('SELECT product_id, color_id FROM product_images WHERE product_id = $1', [p])).rows[0]).toEqual({ product_id: p, color_id: null });
  });

  it('refuses moving a product to another store', async () => {
    const a = await store();
    const b = await store();
    const p = await product(a.store.id);
    const err = await rejection(pool.query('UPDATE products SET seller_id = $2 WHERE id = $1', [p, b.store.id]));
    expect(err.code).toBe('23514');
    expect(err.message).toMatch(/cannot move to another store/);
  });

  it("refuses a ledger row whose store is not the variant's store", async () => {
    const a = await store();
    const b = await store();
    const v = await variant(await product(a.store.id));
    const err = await rejection(pool.query("INSERT INTO inventory_movements (variant_id, seller_id, delta, stock_after, reason) VALUES ($1, $2, 1, 6, 'RESTOCK')", [v, b.store.id]));
    expect(err.code).toBe('23514');
    await pool.query("INSERT INTO inventory_movements (variant_id, seller_id, delta, stock_after, reason) VALUES ($1, $2, 1, 6, 'RESTOCK')", [v, a.store.id]);
  });
});

describe('S3: the stock ledger (4.1, 7.3a)', () => {
  async function ledgerFixture() {
    const { store: st, owner } = await store();
    const v = await variant(await product(st.id), 10);
    return { st, owner, v };
  }
  const move = (v: string, sellerId: string, reason: string, delta: number, extra: { orderId?: string; note?: string; stockAfter?: number } = {}) =>
    pool.query(
      'INSERT INTO inventory_movements (variant_id, seller_id, delta, stock_after, reason, order_id, note) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
      [v, sellerId, delta, extra.stockAfter ?? 10, reason, extra.orderId ?? null, extra.note ?? null]);

  it('accepts only the reason and direction combinations in 7.3a', async () => {
    const { st, owner, v } = await ledgerFixture();
    const buyer = await makeUser();
    const { order } = await makeOrder(buyer.id, [{ sellerId: st.id, items: [{ unitPriceKobo: 100000, variantId: v }] }]);
    const expected: Record<string, { up: boolean; down: boolean }> = {
      OPENING: { up: true, down: false }, RESTOCK: { up: true, down: false }, RETURNED: { up: true, down: false },
      DAMAGED: { up: false, down: true }, SALE: { up: false, down: true }, CORRECTION: { up: true, down: true },
    };
    for (const [reason, ok] of Object.entries(expected)) {
      for (const [dir, delta] of [['up', 2], ['down', -2]] as const) {
        const attempt = move(v, st.id, reason, delta, { orderId: reason === 'SALE' ? order.id : undefined });
        if (ok[dir]) await attempt;
        else expect((await rejection(attempt)).code, `${reason} ${dir}`).toBe('23514');
      }
    }
    // zero delta, negative stock_after, a SALE without an order, an order on a non-SALE row, a long note
    expect((await rejection(move(v, st.id, 'CORRECTION', 0))).code).toBe('23514');
    expect((await rejection(move(v, st.id, 'CORRECTION', -1, { stockAfter: -1 }))).code).toBe('23514');
    expect((await rejection(move(v, st.id, 'SALE', -1))).code).toBe('23514');
    expect((await rejection(move(v, st.id, 'RESTOCK', 1, { orderId: order.id }))).code).toBe('23514');
    expect((await rejection(move(v, st.id, 'DAMAGED', -1, { note: 'x'.repeat(201) }))).code).toBe('23514');
    await move(v, st.id, 'DAMAGED', -1, { note: 'x'.repeat(200) });
    void owner;
  });

  it('refuses every UPDATE and DELETE of a ledger row', async () => {
    const { st, v } = await ledgerFixture();
    const { rows: [m] } = await move(v, st.id, 'RESTOCK', 3);
    for (const q of ['UPDATE inventory_movements SET note = $2 WHERE id = $1', 'DELETE FROM inventory_movements WHERE id = $1']) {
      const err = await rejection(pool.query(q, q.startsWith('UPDATE') ? [m.id, 'edited'] : [m.id]));
      expect(err.message).toMatch(/append-only/);
    }
    expect((await pool.query('SELECT note FROM inventory_movements WHERE id = $1', [m.id])).rows[0].note).toBeNull();
  });

  it('refuses deleting a user who made a ledger entry, an order with a SALE row, or a variant with movements (RESTRICT)', async () => {
    const { st, v } = await ledgerFixture();
    const staff = await makeUser();
    await pool.query('INSERT INTO inventory_movements (variant_id, seller_id, delta, stock_after, reason, actor_user_id) VALUES ($1, $2, 1, 11, $3, $4)',
      [v, st.id, 'RESTOCK', staff.id]);
    expect((await rejection(pool.query('DELETE FROM users WHERE id = $1', [staff.id]))).code).toBe('23503');
    const buyer = await makeUser();
    const { order } = await makeOrder(buyer.id, [{ sellerId: st.id, items: [{ unitPriceKobo: 100000, variantId: v }] }]);
    await move(v, st.id, 'SALE', -1, { orderId: order.id });
    expect((await rejection(pool.query('DELETE FROM orders WHERE id = $1', [order.id]))).code).toBe('23503');
    expect((await rejection(pool.query('DELETE FROM product_variants WHERE id = $1', [v]))).code).toBe('23503');
  });

  it('the TRUNCATE backstop refuses a role outside the test-reset role and allows a member of it', async () => {
    const role = `kova_s3_trunc_${randomUUID().slice(0, 8)}`;
    await withClient(async (c) => {
      await c.query('BEGIN');
      await c.query(`CREATE ROLE ${role} NOLOGIN`);
      await c.query(`GRANT ${role} TO CURRENT_USER`); // the test connection is an ordinary role: SET ROLE needs membership
      await c.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
      await c.query(`GRANT TRUNCATE ON inventory_movements TO ${role}`);
      await c.query(`SET LOCAL ROLE ${role}`);
      await c.query('SAVEPOINT s');
      const err = await rejection(c.query('TRUNCATE inventory_movements'));
      expect(err.message).toBe('inventory_movements cannot be truncated');
      await c.query('ROLLBACK TO SAVEPOINT s');
      await c.query('RESET ROLE');
      await c.query(`GRANT kova_test_reset TO ${role}`);
      await c.query(`SET LOCAL ROLE ${role}`);
      await c.query('TRUNCATE inventory_movements'); // the test reset path
      await c.query('ROLLBACK'); // also drops the temporary role
    });
    expect((await pool.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount).toBe(0);
  });

  it('the test reset still empties the ledger (resetDatabase runs as a member of the test-reset role)', async () => {
    const { st, v } = await ledgerFixture();
    await move(v, st.id, 'RESTOCK', 1);
    await resetDatabase();
    expect((await pool.query('SELECT count(*)::int AS n FROM inventory_movements')).rows[0].n).toBe(0);
  });
});

describe('Invitation and revocation table rules (4.1)', () => {
  const invite = (sellerId: string, email: string, extra: Record<string, unknown> = {}) => pool.query(
    `INSERT INTO seller_invitations (seller_id, email, role, token_hash, token_key_id, expires_at, revoked_at, revoke_reason, accepted_at)
     VALUES ($1, $2, $3, $4, 'k1', now() + interval '7 days', $5, $6, $7)`,
    [sellerId, email, extra.role ?? 'STAFF', randomUUID(), extra.revokedAt ?? null, extra.revokeReason ?? null, extra.acceptedAt ?? null]);

  it('refuses an OWNER invitation, an upper-case email, a half-set revocation and accepted-and-revoked', async () => {
    const { store: st } = await store();
    expect((await rejection(invite(st.id, 'a@test.ng', { role: 'OWNER' }))).code).toBe('23514');
    expect((await rejection(invite(st.id, 'A@test.ng'))).code).toBe('23514');
    expect((await rejection(invite(st.id, 'b@test.ng', { revokedAt: new Date() }))).code).toBe('23514');
    expect((await rejection(invite(st.id, 'b@test.ng', { revokeReason: 'REVOKED' }))).code).toBe('23514');
    expect((await rejection(invite(st.id, 'b@test.ng', { revokedAt: new Date(), revokeReason: 'REVOKED', acceptedAt: new Date() }))).code).toBe('23514');
  });

  it('allows at most one open invitation per store and email; closed ones do not count', async () => {
    const { store: st } = await store();
    await invite(st.id, 'c@test.ng', { revokedAt: new Date(), revokeReason: 'REPLACED' });
    await invite(st.id, 'c@test.ng');
    expect((await rejection(invite(st.id, 'c@test.ng'))).code).toBe('23505');
  });

  it('starts a key revocation at zero and never lets the count go negative', async () => {
    await pool.query("INSERT INTO invitation_key_revocations (key_id, reason, operator, invitations_revoked) VALUES ('k1', 'test', 'tester', 0)");
    const { rows: [r] } = await pool.query("SELECT invitations_revoked, pg_typeof(revoked_at)::text AS t FROM invitation_key_revocations WHERE key_id = 'k1'");
    expect(r).toEqual({ invitations_revoked: 0, t: 'timestamp with time zone' });
    expect((await rejection(pool.query("UPDATE invitation_key_revocations SET invitations_revoked = -1 WHERE key_id = 'k1'"))).code).toBe('23514');
  });
});
