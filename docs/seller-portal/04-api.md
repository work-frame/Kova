# Seller portal design, part 04: API

Part of the seller portal API design, **revision 13, APPROVED by the owner 2026-12-18 (design only; each build step needs its own approval)**. Section 6.
Section numbers are shared by all parts, so a reference such as "section 6.3a" means the same section in every
file. The index, status and change history are in [`docs/seller-portal.md`](../seller-portal.md).

---

## 6. API

All under `/api/v1`, JSON, the existing error format. Prices on the seller and
admin product routes are whole kobo, and the field names say so (`priceKobo`, `compareAtKobo`, `minPriceKobo`), as in the
approved step 3 plan. The buyer routes (catalogue, bag, checkout) stay in naira. Lists use the existing page/limit pattern (max 50).

### 6.1 Application and store

| Method and path | Permission | Notes |
|---|---|---|
| `POST /seller/application` | verified email, not an ADMIN account (D8, 5.4), no store, applications open (6.1a) | Creates the store (PENDING), then the OWNER member and its quota guard row, in one transaction (store first, 5.3a). Body: store name, business type, registration number, city, state, contact email and phone, description, `acceptTerms: true`, optional `skuPrefix`. Slug and SKU prefix set by the server; a suggested prefix is used if free (section 7.4) |
| `GET /seller/application` | member | Status, reason, resubmissions left |
| `PATCH /seller/application` | `application.write` | PENDING or REJECTED only |
| `POST /seller/application/resubmit` | `application.write`, applications open (6.1a) | REJECTED → PENDING, max 3. Locks the store row `FOR UPDATE` (a status change), so the resubmission count cannot be passed by parallel requests |
| `GET /seller/store` | `store.read` | Profile, status, commission rate, SKU prefix, quotas used |
| `PATCH /seller/store` | `store.profile.write` | Description, logo (URL rule in 6.3a), contact email and phone, `lowStockThreshold` (0 to 1,000, default 3; step 4, Q1-A). Store name, slug and SKU prefix locked after approval |
| `POST /seller/store/close` | `store.close`, recent sign-in (D10, 6.8) | D3 |
| `GET /seller/summary` | `store.read` | Counts: products by status, low-stock variants, store orders by status |

### 6.1a When applications are open

Accepting an application that nobody can approve would leave applicants waiting with no way forward. A store is
only useful once it can be approved **and** its products can be approved. Seller approval and product
approval are separate transitions, and the deployment must be able to complete both. Revision 6's
`sellerApprovalAvailable()` is replaced by one function that checks the whole lifecycle:

```
sellerLifecycleOperational(env, capabilities) =
      reviewPathUsable(env, capabilities.admin)          -- admin API: seller review AND product review routes
   OR reviewPathUsable(env, capabilities.operator)       -- D13 operator command: seller AND product subcommands

reviewPathUsable(env, path) is true only if ALL of:
   path.sellerReview  is present      (approve, reject, reopen, suspend, reinstate, close)
   path.productReview is present      (approve, reject, take down)
   and, for the admin API:  ADMIN_API_ENABLED = true
                            and adminMfaPolicy(env) lets an admin through (6.6a): ADMIN_MFA_IMPLEMENTED,
                            or DEPLOY_ENV in (development, test) with ADMIN_MFA_DEV_BYPASS = true
   and, for the operator command: D13 approved and the command built with BOTH subcommand groups (6.6c)
```

`capabilities` is not configuration: it is built from what the code actually contains (the admin router reports
whether its seller and product review routes are mounted; the operator command, if built, reports its
subcommands). A seller-only review path makes the function return **false**.

Rules:

- `SELLER_APPLICATIONS_ENABLED` (validated env, default `false`) lets the owner open applications.
- Applications are accepted only when `SELLER_APPLICATIONS_ENABLED=true` **and**
  `sellerLifecycleOperational()` is true. Otherwise `POST /seller/application` and `.../resubmit` answer 503
  `SELLER_APPLICATIONS_CLOSED` with a plain message. Reads keep working.
- Startup refuses `SELLER_APPLICATIONS_ENABLED=true` when `sellerLifecycleOperational()` is false, using the same
  function, so startup and requests cannot disagree.

Exact combinations:

| Deployment | Applications open only with |
|---|---|
| development, test | `SELLER_APPLICATIONS_ENABLED=true`, `ADMIN_API_ENABLED=true`, `ADMIN_MFA_DEV_BYPASS=true`, `DEPLOY_ENV` development or test, and both review route groups mounted (from step 3 of the build, section 12) |
| staging, production, before the admin MFA stage | Never, unless D13 is approved and the operator command covers both sellers and products |
| staging, production, after the admin MFA stage | `SELLER_APPLICATIONS_ENABLED=true`, `ADMIN_API_ENABLED=true`, real admin MFA |

The bypass alone never opens applications; nor does `ADMIN_API_ENABLED` alone.

**During the build.** Step 2 adds the application routes and the admin seller review routes; product review arrives
in step 3. Between the two, `sellerLifecycleOperational()` is false everywhere, so applications stay closed even in
development. Step 2's tests still exercise the application routes: the tests build the app with an
explicit `capabilities` object (a constructor argument of the app factory, used only by tests; not an env setting
and not reachable in a running server). A test of the real policy uses the real capabilities and expects
"closed" in step 2 and "open" in step 3 (development and test settings above).

### 6.2 Members

| Method and path | Permission | Notes |
|---|---|---|
| `GET /seller/members` | `store.read` | Names and roles. Member emails visible to the owner only |
| `POST /seller/invitations` | `members.manage`, recent sign-in (D10, 6.8) | Email and role. Emails a single-use link (outbox). Members plus usable invitations at most 10 per store (6.7a). Section 6.2a |
| `POST /seller/invitations/:id/resend` | `members.manage`, recent sign-in (D10, 6.8) | Replaces an open invitation (expired or not) with a **new invitation row with a new random id**, so a new token, and a new 7-day expiry; the old row is closed as `REPLACED`. Transaction in 6.2b |
| `GET /seller/invitations` | `members.manage` | List invitations still usable (open and not expired) |
| `DELETE /seller/invitations/:id` | `members.manage`, recent sign-in (D10, 6.8) | Revoke (`REVOKED`) |
| `POST /seller/invitations/accept` | signed in, verified email, not an ADMIN account (D8). No recent sign-in check: the invited person is not the owner | Body: token. The signed-in email must match the invited email. Token works once, expires in 7 days (410 `INVITATION_EXPIRED`; revoked or replaced tokens 410 `INVITATION_NOT_VALID`). Refused if the user already belongs to a store |
| `PATCH /seller/members/:userId` | `members.manage`, recent sign-in (D10, 6.8) | Change role (not to or from OWNER). Locking in 5.3 |
| `DELETE /seller/members/:userId` | `members.manage`, recent sign-in (D10, 6.8) | Not the owner. Locking in 5.3 |

### 6.2a Creating an invitation (transaction)

0. Take the shared key lock on the **current** key and check it is not revoked (6.2c, "Key lock"); if it is:
   503 `INVITATION_KEY_REVOKED`, nothing written.
1. Lock the store `FOR SHARE` and the caller's member row `FOR SHARE`; re-check role and status (section 5.1).
   Then lock the store's quota guard `FOR UPDATE` (6.7a), because a new invitation uses a members-plus-invitations
   slot.
2. Close expired open invitations for this store and email:
   `UPDATE seller_invitations SET revoked_at = clock_timestamp(), revoke_reason = 'EXPIRED'
    WHERE seller_id = $store AND email = $email AND accepted_at IS NULL AND revoked_at IS NULL
      AND expires_at <= clock_timestamp()`.
3. If an open invitation that is **not** expired remains: 409 `INVITATION_PENDING` with its id. The owner can
   resend it (which replaces it) or revoke it. A second live link for the same person is never created.
4. Refuse if the email already belongs to a member of this store (409 `ALREADY_MEMBER`). Count members plus usable
   invitations against the combined limit of 10 (expired ones no longer count after step 2); 409 `QUOTA_REACHED`.
5. Insert the new invitation, its outbox email and the audit row; commit.

Parallel invitation requests for one store run one after the other, because each locks the store's quota guard in
step 1. What the second one gets depends on what it asks for:

| Second request | Outcome |
|---|---|
| Same store, **same email** as the first | It sees the first's committed open invitation in step 3: 409 `INVITATION_PENDING` |
| Same store, **different email** | It succeeds if the combined members-plus-invitations limit still has room after the first (step 4); otherwise 409 `QUOTA_REACHED` |
| Different store | Unrelated: different quota guard, both succeed (each within its own store's limit) |

The partial unique index on (store, email) stays as a backstop for the same-email case: if any code path ever
skipped the guard, the second insert would be refused and the service maps that unique violation (`23505` on this
index) to the same 409. Accepting an invitation locks its row `FOR UPDATE`, checks it is open and unexpired
at `clock_timestamp()`, then sets `accepted_at` and creates the member row in the same transaction (6.2b; the member row is written first).

An expiry job is not needed: expired invitations are closed when someone invites the same email again, and they
never count or work in the meantime.

### 6.2b Resend, revoke and accept: one locking rule

All three change an existing invitation, so all three take the same locks in the same order and re-check the row
after locking:

| Step | Resend | Revoke | Accept |
|---|---|---|---|
| Find | By id **and** this store | By id **and** this store | By `token_hash` (no lock yet), to learn the store and the invitation's `token_key_id` |
| 0 | Shared key lock on the **current** key; if revoked: 503 `INVITATION_KEY_REVOKED` (6.2c) | none (closing a row needs no key) | Shared key lock on the invitation's `token_key_id`; if revoked: 410 `INVITATION_NOT_VALID` (6.2c) |
| 1 | Store `FOR SHARE`, caller's member row `FOR SHARE` | same | Store `FOR SHARE` (status must allow members) |
| 2 | Quota guard `FOR UPDATE` | same | same |
| 3 | Invitation row `FOR UPDATE` | same | same |
| 4 | Re-check: still open (`accepted_at` and `revoked_at` NULL). If not: 409 `INVITATION_NOT_OPEN` | same | **Lock the signed-in user's `users` row `FOR UPDATE`, before any write (Q18).** Then re-check: still open **and** `expires_at > clock_timestamp()`, email matches the signed-in user, the account is not ADMIN (D8: 403 `ADMIN_ACCOUNT_NOT_ALLOWED`), user in no store. If revoked or replaced: 410 `INVITATION_NOT_VALID`; expired: 410 `INVITATION_EXPIRED` |
| 5 | In order, in the same transaction: (a) close the old row (`REPLACED`); (b) generate a **new random invitation id** (UUID v4 from the crypto random source; never reuse or derive from the old id); (c) derive the new token from the new id with the **current** key; (d) insert the new row with the new id, `token_hash`, `token_key_id`, same email and role, new expiry; (e) insert the new outbox event (payload: the new id); (f) audit; commit | Close it (`REVOKED`), audit | Insert the member row, **then** set `accepted_at` and `accepted_by`, audit (Q18) |

Because every path locks the quota guard and then the row, operations on one invitation run one after the other,
and the second always sees the first's committed result:

| Race | Outcome |
|---|---|
| Resend commits first, then accept with the old token | Accept finds the row `REPLACED`: 410 `INVITATION_NOT_VALID`. The old token can never be accepted afterwards. The new token works |
| Accept commits first, then resend | Resend finds the row accepted: 409 `INVITATION_NOT_OPEN`. The person is already a member |
| Revoke and accept | Same pattern: the first to commit wins, the second is refused |
| Two resends | The second finds the row `REPLACED`: 409. One new invitation exists |

Because the token is derived from the invitation id (6.2c), a new token needs a new id: reusing the old id with the
same key would give **exactly the same token**. That is why resend always inserts a new row with a fresh random id
and never updates the old row's token. The old token hash stays on the closed row, so the old link still resolves
(to a closed invitation) and is refused, rather than being unknown; this holds even if the old email is delivered
late. Required test: with the same key, the new token differs from the old one, the old one is refused after the
resend, and the new one works.

**Why accept locks the user first, and what happens across stores (corrected by Q18, 2026-12-28).** Accept does not
lock any member row (the person is not a member yet). Saving `accepted_by` takes a weak foreign-key lock on the user
row, and inserting the member makes the D8 trigger ask for the strong one. In the order first written here (mark the
invitation accepted, then insert the member) that is an upgrade of a shared lock, and it can deadlock: 6 of 28 timings
for one person accepting two stores' invitations at once, 10 of 28 for applying while accepting. So accept takes the
user row `FOR UPDATE` before any write, and inserts the member before marking the invitation. Two accepts by one person
then run one after the other: the second sees the membership in step 4 and answers 409 `ALREADY_IN_STORE`, and its
invitation stays open. The unique index on `seller_members.user_id` stays as the final authority.

Required tests: each race in both orders, using a test pause between steps 3 and 5 (the same technique as the G4
outbox tests); and two accepts by one person for two stores at once: exactly one membership, the other 409
`ALREADY_IN_STORE` with its invitation still open.

### 6.2c Invitation token delivery (no stored plaintext token)

The invitation email is sent later by the outbox worker, but the token must never be stored in a usable form:
`seller_invitations` keeps only its hash, and the outbox payload must not carry it either. So the token is not
stored anywhere; it is **derived** again when the email is built.

| Item | Rule |
|---|---|
| Token | `token = HMAC-SHA256(key, "kova-seller-invitation:" + invitation_id)`, 32 bytes, base64url in the link. The invitation id is a random UUID, so tokens are unpredictable without the key |
| Stored | At creation the service derives the token once, stores `seller_invitations.token_hash = SHA-256(token)` and `token_key_id` (which key), and discards the token in the same request. Never the token itself |
| Outbox payload | `{ "invitationId": "...", "sellerId": "..." }` only. **No token, no link, no key** |
| Sending | When the worker builds the email (`outbox/messages.ts`), it loads the invitation by id, takes the key named by `token_key_id`, derives the token again, and puts the link in the message. The token exists only in the worker's memory and in the email itself |
| Accept | Hash the presented token and look it up by `token_hash` (as today for reset tokens). The key is not needed to accept |
| Logs | The link and token are never logged; the mailer's log redaction covers the invitation path and the `token` query value |

**Keys.**

| Item | Rule |
|---|---|
| Where | `INVITE_TOKEN_KEYS` in the validated env, set from the deployment's secret store (never in the repository, never in the database): a list of `keyId:base64key`, each key at least 32 random bytes. `INVITE_TOKEN_CURRENT_KEY` names the key used for new invitations |
| Who can read it | Only the API process (which also runs the outbox worker). Database access alone is not enough to make a token |
| Startup | In every environment where invitations are enabled, startup refuses a missing or short key, a duplicate key id, or a current key id that is not in the list. Tests use a fixed test key |
| Rotation | Add the new key to the list and make it current; new invitations use it. Keep the old key until every invitation made with it has expired or closed (at most 7 days, plus the outbox retry window, about 21 hours with the current schedule), then remove it. An invitation whose key is gone can no longer have its link built; its email becomes the no-link notice, like a closed one (below) |
| Suspected leak | Removing the key from the list is **not enough** on its own: tokens already made with it would keep working, because acceptance checks only the stored hash. Run the key revocation command below first, then switch keys |

**Key lock (revision 9): one rule for every use of a key.** Every operation that makes, sends or accepts a token
takes a transaction-scoped PostgreSQL advisory lock on the key id **before any row lock**, then reads
`invitation_key_revocations` in a **separate statement after** the lock is granted. Under `READ COMMITTED` each
statement takes a fresh snapshot, so that read sees any revocation that committed while the request waited.

```
shared:     SELECT pg_advisory_xact_lock_shared(hashtext('kova-invitation-key:' || $keyId))
exclusive:  SELECT pg_advisory_xact_lock(hashtext('kova-invitation-key:' || $keyId))
```

| Operation | Key locked | Mode | After the lock |
|---|---|---|---|
| Invitation create (6.2a step 0) | the current key | shared | If revoked: 503 `INVITATION_KEY_REVOKED`, nothing written |
| Resend (6.2b step 0) | the current key, which makes the new token | shared | Same |
| Accept (6.2b step 0) | the invitation's `token_key_id` | shared | If revoked: 410 `INVITATION_NOT_VALID` |
| Email render (below) | the invitation's `token_key_id` | shared | If revoked or no longer listed: the no-link notice |
| Key revocation command | the key being revoked | exclusive | Steps 2 to 5 below |

- Shared holders do not block each other, so normal invitation traffic is not serialized.
- The exclusive lock waits until every transaction that already holds the shared lock on that key has committed or
  rolled back. Requests that arrive later queue behind it (PostgreSQL grants lock requests in arrival order), so the
  command is not starved and nothing slips past it.
- The lock is released at commit or rollback; nothing is held between transactions.
- Revoking one invitation (`DELETE /seller/invitations/:id`) takes no key lock: it derives and checks no token, and
  closing a row is always safe.
- **One helper, one rule (revision 10).** Only `lockInvitationKey(tx, keyId, 'shared' | 'exclusive')` in
  `modules/seller/invitation-key-lock.ts` takes this lock. It holds the namespace (`kova-invitation-key:`) and the
  hash rule, takes the lock, then reads `invitation_key_revocations` in a second statement **on the same `tx`**,
  and returns whether the key is revoked. Its type accepts only a transaction handle, never the pool, so the lock
  and the read cannot run on different connections. No other file builds this SQL (static test, S2).
  Revision 11: the type is not the only guard. In the statement after taking the lock, the helper also checks that
  `pg_locks` shows that advisory lock as granted to `pg_backend_pid()`. A transaction-scoped advisory lock taken
  outside a transaction is released when its statement ends, so on a pool or a bare client the check fails and the
  helper throws instead of returning a result.
- `hashtext` is 32-bit, so two key ids can share a lock number. That only makes unrelated operations wait for each
  other briefly; it cannot let anything skip a check. Checked: the only other advisory lock in the code
  (`wishlist.service.ts`) uses a different prefix (`wishlist:`); a shared number there would also only cost a wait.

**Key revocation command (emergency, always built).** For a suspected leak of one key. It does not depend on D13:
it is a maintenance command like `outbox:retry`, run on the server, with no HTTP endpoint.

`npm run invitations:revoke-key -- <keyId> --reason "<text>" --operator "<name>"` (preview only) and the same with
`--yes` to act. In **one transaction**:

1. Take the **exclusive** key lock (above). This waits for every create, resend, accept and email render using the
   key right now. Once it is granted, every invitation made with the key so far is committed and visible, and no
   new one can be made with it until this transaction ends.
2. Insert the revocation row: key id, `revoked_at = clock_timestamp()`, reason, operator and
   `invitations_revoked = 0` (written explicitly; the real count follows in step 5). The primary key makes a second
   run for the same key fail clearly instead of doing anything twice.
3. Find the stores that have open invitations made with that key. Lock their quota guards `FOR UPDATE` in
   ascending store id, then those invitation rows `FOR UPDATE` in ascending id (the global lock order, section 8).
   This set can only shrink while the command runs, never grow: a new invitation with this key would need the
   shared key lock.
4. Re-check each locked row is still open (an accept or resend holding the store's guard may have closed it just
   before); skip any that is not. Close the rest: `revoked_at = clock_timestamp()`, `revoke_reason = 'KEY_REVOKED'`.
5. Set `invitations_revoked` to the number of rows actually closed in step 4; write one audit row
   `invitation_key_revoked` (key id, count, reason, operator) and one `seller_invitation_revoked` row per affected
   store (its count, reason `key revoked`); commit.

Lock order inside the command: key lock (position 0), then quota guards (6c), then invitations (6d). Every other
transaction that touches the key takes the key lock first too, so the key lock cannot cause a deadlock.

At the end the command prints the count and this line: "Emails built before this revocation may still reach the
mail provider for up to N seconds (the send timeout); their links are already refused." (See "Email render" below.)

Afterwards, and in every case, a revoked key is refused everywhere:

| Where | Rule |
|---|---|
| Accept | After the shared key lock: refused if the invitation is closed **or** its `token_key_id` is in `invitation_key_revocations` (410 `INVITATION_NOT_VALID`). With the key lock no open invitation made with a revoked key can exist; the key check stays as a second line |
| Email render | See "Email render and revocation" below: no token is derived from a key after its revocation commits |
| Invitation create and resend | After the shared key lock: refused (503 `INVITATION_KEY_REVOKED`) if the current key is revoked, until the deployment switches keys |
| Startup | Refuses a current key that is in `invitation_key_revocations` |

**Email render and revocation: the point-in-time rule.** The worker builds an invitation email with a new render
function in `outbox/messages.ts`, shaped like today's `readOrder`: one short read-only transaction on its own
connection with `statement_timeout`. Inside it, in this order: read the invitation's `token_key_id` (it never
changes for a row); take the shared key lock on it; then, in later statements, read the revocation table and the
invitation again; derive the token **only if** the key is listed and not
revoked and the invitation is open; commit. Otherwise it builds the no-link notice.

| Question | Answer |
|---|---|
| Can a token be derived after the revocation commits? | No. A render that holds the shared lock finishes before the command's exclusive lock is granted; a render that starts later waits, then sees the revocation and builds the notice |
| Can an email with a link still be sent after the revocation commits? | Yes, for a short, bounded time. The send runs after the render transaction ends and holds no lock (the approved worker's rule, unchanged). An email rendered just before the command took its lock can reach the mail provider up to one send timeout (`OUTBOX_SEND_TIMEOUT_MS`, 30 s by default) after the command commits. Its link is already refused at accept. If that send fails, the retry renders again and sends the notice |
| What if the render waits too long for the lock? | It fails like any other render failure (`statement_timeout`), and the event is retried with the normal backoff; the retry builds the notice |
| Is the send timeout a real limit? | Yes, checked: the worker aborts the send when `OUTBOX_SEND_TIMEOUT_MS` passes, and the SMTP adapter destroys its socket on that abort (its own connection, greeting and socket timeouts are set at 80% of it as a second line). Any future provider adapter must honour the same abort signal, which is already the adapter contract |
| When does the render's transaction end? | Before the render returns. The render function commits (or rolls back on any error) and releases its connection in a `finally` block, then returns the message; the worker only starts the send after the render has returned. So no key lock and no transaction is open during the send |
| Why not hold the lock through the send? | It would change the approved worker (no lock or transaction during a send) and make the emergency command wait on the mail provider. The bounded window above is the documented contract instead |

Then the operator makes a new key current (6.2c Keys) and restarts. Store owners see the revoked invitations in
their list with the reason and can send new ones, which use the new key.

Required tests (S2): after the command, every old token made with the key is refused at once, including one for an
invitation created while the command ran (test pause); queued emails for those invitations are no-link notices; the
audit rows and the count are right; a second run is refused; invitation create is refused until the key is
switched; startup refuses the revoked key as current; invitations made with other keys are untouched.

Required tests for the key lock (S2, revision 9), each with a test pause so both orders are forced:

- **Create in a store with no open invitation under the key** (the reviewer's sequence). Create first (paused after
  its shared lock): the command waits, then closes the new invitation and counts it. Command first (paused after
  its exclusive lock): the create waits, then gets 503 `INVITATION_KEY_REVOKED` and writes nothing. In both orders,
  after the command commits, no open invitation made with the key exists.
- **Resend** (revision 10: exact end states). K is the key being revoked; the resend always makes its new token
  with the current key.

  | Case | End state |
  |---|---|
  | Resend first, current key K | Old invitation `REPLACED`; the new invitation (key K) is then closed `KEY_REVOKED` by the command and counted |
  | Command first, current key K, old invitation also made with K | Old invitation `KEY_REVOKED` by the command; the resend waits, then gets 503 `INVITATION_KEY_REVOKED` and writes nothing |
  | Command first, current key K, old invitation made with another key K0 (not revoked) | The command does not touch the old invitation; the resend gets 503; the old invitation stays open with K0 |
  | Revoking K0 (the old invitation's key) while the current key is another key K1 | The resend takes no lock on K0; the two meet at the store's quota guard. Resend first: old `REPLACED`, the command skips it at its re-check, the new invitation (K1) stays open. Command first: old `KEY_REVOKED`, the resend finds it closed: 409 `INVITATION_NOT_OPEN` |
- **Accept** in both orders: accepted before the command, or 410 after it.
- **Email render** in both orders: a link before, the no-link notice after; a counter in the test key provider shows
  no token derived after the command commits.
- A create that uses **another** key is not blocked by the command.
- **Helper and connection (revision 10):** a static test finds `pg_advisory` with the `kova-invitation-key:` prefix
  only in `invitation-key-lock.ts`; a test checks through `pg_locks` that the advisory lock and the revocation read
  belong to the same backend (`pg_backend_pid()`); a test using the worker's `beforeSend` hook checks that, when the
  invitation email is about to be sent, no advisory lock for its key is held and the render's connection has been
  released; a provider that never answers is aborted at the send timeout for the invitation email. Revision 11: the
  helper throws when given the pool or a client outside a transaction (cast past the type in the test).
- The revocation row exists with `invitations_revoked = 0` before step 5 (test pause) and holds the real count after
  commit; `revoked_at` is a `timestamptz`.

**When the email cannot or should not be sent.**

| Case | Behaviour |
|---|---|
| Invitation already closed (accepted, revoked, replaced, expired, key revoked) or its key removed or revoked, when the worker builds the email | The template builds a short notice **with no link and no token** ("This store invitation is no longer active. If you expected one, ask the store owner to send it again."), and the event is sent and marked `SENT` normally. This keeps the approved outbox worker completely unchanged (no new "skip" outcome); only the template for this event type decides what the message says |
| Provider keeps failing | Normal outbox retries, then `FAILED` with the usual alerts. The event payload holds only ids, so a failed event keeps no token material and nothing needs deleting. The invitation stays open until it expires; the owner can resend, which makes a new invitation and a new token |
| Owner resends while an old email is still queued | The old event finds its invitation `REPLACED` and sends the no-link notice (first row); the new event sends the new link. The invited person may receive both; only the new link works |

Required tests (S2): after creating, resending and accepting invitations, a scan of every column of
`seller_invitations` and every `outbox_events` payload finds no token and no link; the token in the delivered email
(test SMTP server) hashes to the stored `token_hash`; a token derived with the wrong key is refused at accept; a
closed invitation's queued event sends the no-link notice (checked: the delivered message contains no token); startup refuses each bad key
configuration; key rotation: an invitation made with the old key still sends while the old key is listed.

### 6.3 Products

| Method and path | Permission | Notes |
|---|---|---|
| `GET /seller/products` | `store.read` | Filter by status, search, page |
| `POST /seller/products` | `products.write` | Creates a DRAFT. Needs a category and a name (Q2). Category must exist. Slug generated (unique, 7.4). Model SKU must start with the store prefix |
| `GET /seller/products/:productId` | `store.read` | Everything, including variants with stock, held and available, review note |
| `PATCH /seller/products/:productId` | `products.write` | name, subtitle, description, categoryId, sku, materials, careInstructions, specifications, and `images` (the whole list, in order, so one edit can change all four D4 fields and be one audit row). Any other field: 422 (Q7a). Allowed by status (section 3.4, D4). The slug never changes (Q6) |
| `POST /seller/products/:productId/submit` | `products.write` | DRAFT or REJECTED → PENDING_REVIEW after the submit checks |
| `POST /seller/products/:productId/withdraw` | `products.write` | PENDING_REVIEW → DRAFT |
| `POST /seller/products/:productId/archive` | `products.write` | ACTIVE, DRAFT or REJECTED → ARCHIVED (M2-A) |
| `POST /seller/products/:productId/restore` | `products.write` | ARCHIVED → PENDING_REVIEW, with `failedChecks` in the answer (Q15) |
| `POST/PATCH/DELETE /seller/products/:productId/colors[/:colorId]` | `products.write` | Delete refused while a variant uses it |
| `POST/PATCH/DELETE /seller/products/:productId/sizes[/:sizeId]` | `products.write` | Same |
| `POST/PATCH/DELETE /seller/products/:productId/images[/:imageId]` | `products.write` | URL rule in 6.3a. D6 decides how files reach the host |
| `POST /seller/products/:productId/variants` | `products.write` | Colour and size must belong to this product (DB-enforced). SKU must start with the prefix. Initial stock goes in as an `OPENING` movement |
| `PATCH /seller/variants/:variantId` | `prices.write` for price fields, `products.write` for `isActive` and `sku` | Section 7.2. At least one of the two before the body is read, then every field sent needs its own; one missing refuses the whole request |

**Order of the checks on a product route:** signed in (401); admin account (403), no store (404), role (403), store
status (409); rate limit (429); the product, then its colour, size or image (404); product status, and the store status
that this product status needs (409); body (422); then everything again under the locks. Another store's id, an unknown
id, text that is not an id and a child of another product get the same 404, whatever the body holds. Admin routes keep
422 for a malformed id.

**Error codes:** 409 `PRODUCT_STATUS_NOT_ALLOWED`, `STORE_STATUS_NOT_ALLOWED`, `QUOTA_REACHED`, `SKU_TAKEN`,
`VARIANT_EXISTS` (same colour and size), `COLOR_CODE_TAKEN`, `SIZE_CODE_TAKEN`, `COLOR_IN_USE`, `SIZE_IN_USE`; 422
`VALIDATION_FAILED`, `SUBMIT_CHECKS_FAILED`, `LARGE_PRICE_CHANGE`, `VARIANT_STARTS_INACTIVE`, `ACTIVE_PRODUCT_INCOMPLETE`,
`IMAGE_URL_NOT_ALLOWED`; 503 `BUSY`, `IMAGE_HOSTING_NOT_CONFIGURED`.

### 6.3a Image URLs (until D6 is built)

Sellers do not upload files in this stage. They send the URL of an image already on an approved KOVA image host.
Every image URL a seller sends (product images, store logo) must pass all of these checks, in the service, before
any database write. Any failure is 422 `IMAGE_URL_NOT_ALLOWED` with the reason.

Checks on the **raw input string, before any parsing** (so nothing can be normalised away first):

| # | Rule |
|---|---|
| 1 | At most 2,048 characters, ASCII only, no spaces or control characters |
| 2 | Starts with exactly `https://` (lower case). The raw path is everything from the first `/` after that prefix |
| 3 | No backslash anywhere |
| 4 | The raw path contains only `A-Z a-z 0-9 - _ . ~ /`. **No `%` at all**, so no percent-encoding of any kind (single `%2e`, double `%252e`, a space `%20`). KOVA-controlled hosts name their files with these characters only |
| 5 | Splitting the raw path on `/`, no segment is `.` or `..`, and no segment is empty apart from the one before the leading `/` (so no `//`, and no trailing `/`) |
| 6 | No `?` and no `#` (no query string, no fragment) |
| 7 | No `@` before the first `/` of the path (no user name or password) |

Checks after parsing (WHATWG `URL`, as Node implements it):

| # | Rule |
|---|---|
| 8 | It parses as an absolute URL with scheme exactly `https:` and empty user name and password |
| 9 | **The input is already in normalised form:** `new URL(input).href` must equal the input exactly. If the parser would change anything (dot segments, encoding, case of the host, a default port, a trailing character), the URL is refused instead of being silently rewritten. This is what makes the raw checks above and the parsed checks below look at the same string |
| 10 | The URL's origin is **exactly equal** to one entry of `IMAGE_HOST_ORIGINS`. No wildcards, no subdomain or suffix matching: `https://img.kova.ng` does not allow `https://evil.img.kova.ng` or `https://img.kova.ng.evil.com`. A port is allowed only if the entry names it |
| 11 | The parsed `pathname` passes rules 4 and 5 again (a second check on the parser's output; with rule 9 it is the same string) |
| 12 | The path ends in `.jpg`, `.jpeg`, `.png`, `.webp` or `.avif` (any letter case) |

The stored value is the input, which rule 9 has proved equal to the parser's normalised form.

**Decoding policy.** KOVA never percent-decodes a stored image URL: the API stores and returns the exact string,
and the storefront puts it into `src` as is. Because rule 4 allows no `%`, decoding it once, twice or any number of
times returns the same string, so no later component can turn it into a traversal.

Checked against Node 22's `URL` while writing revisions 5 and 6: `/a/%2e%2e/b.png`, `/a/.%2e/b.png`, `/a/../b.png`,
`:443`, an upper-case host and a backslash are all rewritten by the parser, so rule 9 refuses them; `//` is not
rewritten, which is why rule 5 checks for it on the raw input. `/a/%252e%252e/b.png` is **not** rewritten by the
parser (double encoding survives), which is why rule 4 refuses every `%` on the raw input.

`IMAGE_HOST_ORIGINS` is a comma-separated list in the validated env. Startup checks each entry: it must parse as a
URL with scheme `https:`, **in every environment** (there is no `http:` exception, because image URLs must be
`https://` and an `http:` origin could never match), and must be a bare origin with no path, query or fragment;
otherwise startup fails. Tests never load images, so they configure an `https://` test origin such as
`https://img.kova.test`; local development can rely on the seed's relative image paths or an HTTPS host. **If the list is
empty, every image write is refused** with 503 `IMAGE_HOSTING_NOT_CONFIGURED`. Because submitting a product needs at
least one image (3.4), products cannot be submitted for review in a deployment with no image host configured; that
is intended.

The server never fetches, downloads or follows an image URL (no server-side request, so no request forgery
risk). The storefront displays the URL in an `<img>` tag, and **browsers do follow redirects for images**, which
no server-side check can see. So:

- **Which origins may be listed.** An origin goes into `IMAGE_HOST_ORIGINS` only if KOVA controls it and it
  serves stored image files directly. It must not offer redirect endpoints (open or otherwise), proxy or
  "fetch from URL" endpoints, resize-by-URL services that accept an outside source, or uploads by anyone other
  than KOVA's own upload flow. The owner confirms this before adding an origin; it goes on the deployment
  checklist (section 13). A general file-sharing or social media domain is never listed.
- **Defence in depth (storefront integration stage).** The storefront's Content-Security-Policy sets `img-src`
  to its own origin plus exactly the origins in `IMAGE_HOST_ORIGINS`. Browsers check every redirect target
  against `img-src`, so a redirect can only end at an origin in that list. CSP does **not** stop redirects, does
  not keep a redirect on the original host (it may go to another listed origin), and ignores path restrictions
  after a redirect. It narrows where an image can come from; the rule above (no redirect endpoints on approved
  hosts) remains the main control. Recorded as a requirement for that stage; this stage only provides the list.

Existing rows are not re-validated: the seed's KOVA Studio images are relative paths (`/images/...`) served by the
storefront itself, and stay as they are. The seller API never accepts a relative path.

When D6 is built (for example Cloudflare R2 with signed uploads), its public origin is added to
`IMAGE_HOST_ORIGINS` and these rules stay.

Required tests (S4): each rule with a passing and a failing case, including `http:`, `HTTPS://` (upper case),
credentials, a lookalike host (`img.kova.ng.evil.com`), a subdomain of an allowed host, an unlisted port, a
default port written out (`:443`, refused by rule 9), upper-case host (refused by rule 9), a query string, a
fragment, a non-image extension, `/a/../b.png`, `/a/./b.png`, `/a/%2e%2e/b.png`, `/a/%2E%2e/b.png`,
`/a/.%2e/b.png`, `/a%2fb.png`, `/a/%5c/b.png`, the double-encoded `/a/%252e%252e/b.png`, `/a/%252fb.png` and
`/a/%255cb.png`, `%25` alone, `%20`, a backslash, `//`, a non-ASCII character, a relative path, an `http:` entry in
`IMAGE_HOST_ORIGINS` (startup refused), and an over-long URL; one valid URL that passes every rule; empty allowlist refuses every image write; bad allowlist
entries stop startup.

### 6.4 Inventory

| Method and path | Permission | Notes |
|---|---|---|
| `GET /seller/inventory` | `store.read` | Every variant: stock, held now, available, low-stock flag (available ≤ store threshold, default 3), product name and status, SKU, colour, size, on or off. Filters `search` (product name or SKU), `status`, `lowStock=true`. Archived products only with `status=ARCHIVED`. Sorted by product name, SKU, id |
| `POST /seller/variants/:variantId/stock-adjustments` | `inventory.adjust` | Body: `delta` (non-zero integer), `reason` (RESTOCK, RETURNED, DAMAGED, CORRECTION; the direction must match section 7.3a, else 422 `ADJUSTMENT_DIRECTION_INVALID`), `note` (required for CORRECTION and DAMAGED), optional `expectedStock`. OPENING and SALE are refused here (422): only the system writes them. **Header `Idempotency-Key` (UUID) required** (amendment M3): missing or malformed is 422 `IDEMPOTENCY_KEY_REQUIRED`; the same id for anything different is 422 `IDEMPOTENCY_KEY_REUSED`. Answers 201 with the new numbers and the ledger line; a repeat of a request that succeeded answers 200 with the original line, today's numbers and `repeated: true`. Limit `SELLER_STOCK`. Section 7.3 |
| `GET /seller/variants/:variantId/stock-movements` | `store.read` | The ledger for one variant, highest `movement_no` first. A person's name only, never an email or user id |

### 6.5 Store orders

The buyer's order number identifies a store order: a store has at most one store order per order (existing unique
index), so `/seller/orders/:orderNumber` finds `seller_orders` for that order **and this store**, or 404.

| Method and path | Permission | Notes |
|---|---|---|
| `GET /seller/orders` | `store.read` | Filter by status. Newest first |
| `GET /seller/orders/:orderNumber` | `store.read` | This store's items and totals, status timeline for this store order, delivery details per section 5.5 |
| `POST /seller/orders/:orderNumber/ship` | `orders.fulfil` | `TO_FULFIL` → `SHIPPED`. Carrier and tracking number required. Emails the buyer (`order.shipped`) |
| `POST /seller/orders/:orderNumber/deliver` | `orders.fulfil` | `SHIPPED` → `DELIVERED` |
| `GET /seller/activity` | `activity.read` | The store's audit events, page by page |

The buyer order status follows its store orders, in the same transaction (section 8), by the rule in 6.5a. The
existing section 7a checks allow status changes.

### 6.5a Buyer order status from store orders

One pure function, `deriveOrderStatus(current, storeOrderStatuses)`, called by ship and deliver after they update
their store order, with the buyer order row locked. Let **L** be the store orders of the order that are **not**
`CANCELLED`.

Checked in this order; the first matching line decides:

| # | Condition | Result |
|---|---|---|
| 1 | Current buyer status is not `PAID`, `PROCESSING` or `SHIPPED` (unpaid, already `DELIVERED`, `CANCELLED` or `REFUNDED`) | No change |
| 2 | **L is empty** (every store order cancelled) | **No change.** Fulfilment never decides a fully cancelled order; the cancellation or refund flow does (payments stage), and it sets `CANCELLED` or `REFUNDED`. The function can never return `SHIPPED` or `DELIVERED` here |
| 3 | Any store order in L is `AWAITING_PAYMENT` | No change (not a paid order; cannot happen after rule 1, kept as a guard) |
| 4 | Every store order in L is `DELIVERED` | `DELIVERED` |
| 5 | Every store order in L is `SHIPPED` or `DELIVERED` | `SHIPPED` |
| 6 | At least one store order in L is `SHIPPED` or `DELIVERED` (the rest `TO_FULFIL`) | `PROCESSING` |
| 7 | Otherwise (every store order in L is `TO_FULFIL`) | No change: the buyer order keeps whatever status it has (normally `PAID`; the test asserts "unchanged" for each of `PAID`, `PROCESSING` and `SHIPPED`) |

Rules 4 to 6 only apply when L has at least one member, because rule 2 runs first. "Every" is never true of an
empty set here.

The cases the reviewer named:

| Store orders | Buyer order |
|---|---|
| All cancelled | Unchanged by fulfilment (rule 2); set to `CANCELLED` or `REFUNDED` by the cancellation or refund flow |
| Some cancelled, the others shipped | `SHIPPED` (rule 5) |
| Some cancelled, the others delivered | `DELIVERED` (rule 4) |
| Some delivered, others shipped | `SHIPPED` (rule 5) |
| Some shipped or delivered, others still to fulfil | `PROCESSING` (rule 6) |
| All delivered | `DELIVERED` (rule 4) |

The status only moves forward (`PAID` → `PROCESSING` → `SHIPPED` → `DELIVERED`). If the rule would move it back,
the function keeps the current status and logs a warning; with ship and deliver as the only transitions in this
stage, that cannot happen, and a test proves it. Each change writes an `order_events` row (buyer timeline).

Seller cancellation of a paid store order is not offered: it needs a refund (payments stage). Until then a store
asks KOVA support.

### 6.6 Admin review routes (the minimum this stage needs)

The admin portal stage adds screens and more tools. This stage adds only what approval and suspension need. Every
route has, in this order: `requireAuth`, `requireRole('ADMIN')`, `requireAdminMfa` (section 6.6a), then
`ADMIN_WRITE` for writes. None of them is usable in staging or production in this stage.

| Method and path | Notes |
|---|---|
| `GET /admin/sellers?status=` / `GET /admin/sellers/:sellerId` | Applications and stores |
| `POST /admin/sellers/:sellerId/approve` | Body: `checklist` (all six items of section 3.3 marked checked, else 422 naming the missing ones), optional `commissionBps` (0 to 10000) |
| `POST /admin/sellers/:sellerId/reject` / `suspend` / `reinstate` / `close` | Reason required for reject, suspend, close. A reject may list failed checklist items |
| `POST /admin/sellers/:sellerId/reopen` | Only REJECTED with `resubmissions = 3` (else 409 `NOT_REOPENABLE`). Reason required. Status stays REJECTED, `resubmissions` set to 0, `status_reason` set to the reason. Store row `FOR UPDATE`. Audit `seller_reopened`, email `seller.reopened` (section 3.1) |
| `GET /admin/products?status=PENDING_REVIEW` / `GET /admin/products/:productId` | Review queue |
| `POST /admin/products/:productId/approve` / `reject` / `take-down` | Reason required for reject and take-down |

### 6.6a Production boundary for admin routes (enforced in code)

Admin MFA is a launch blocker and is built in the admin portal stage. Until then the seller API must not add any
admin access path in staging or production. Three controls, all in code and tested:

| Control | Mechanism | Effect |
|---|---|---|
| 1. Not mounted by default | `ADMIN_API_ENABLED` in the validated env (`config/env.ts`), default `false`. `app.ts` mounts the admin router only when it is `true` | Disabled: every `/api/v1/admin/*` path answers the normal 404, the same as an unknown path |
| 2. MFA required on every route | `requireAdminMfa` middleware. It passes only if the current session has a valid admin MFA verification. Sessions have no MFA field yet (added by the admin MFA work), so **in this stage no session can pass it**, except through the development bypass under the policy below | `role = ADMIN` alone is never enough |
| 3. Startup refusal | Startup applies the same policy function as the middleware and refuses to start where the policy says no (below) | A misconfigured server does not start, instead of starting with a hole |

**Environment policy (one function, `adminMfaPolicy(env)`, used by both startup and the middleware).** Today
`NODE_ENV` is only `development`, `test` or `production`, and a staging server would run as `production`. So this
design adds `DEPLOY_ENV` to the validated env: `development`, `test`, `staging` or `production`. It must equal
`NODE_ENV` for development and test, and must be `staging` or `production` when `NODE_ENV=production`.

| `DEPLOY_ENV` | Admin MFA bypass | Admin API before MFA is built | Startup refuses |
|---|---|---|---|
| development | Allowed only if `ADMIN_MFA_DEV_BYPASS=true` | Usable with the bypass | nothing extra |
| test | Allowed only if `ADMIN_MFA_DEV_BYPASS=true` | Usable with the bypass | nothing extra |
| staging | **Never** | **Not usable**: real MFA required | `ADMIN_MFA_DEV_BYPASS=true`; `ADMIN_API_ENABLED=true` while `ADMIN_MFA_IMPLEMENTED` is false |
| production | **Never** | **Not usable**: real MFA required | the same as staging |

The bypass is also refused whenever `NODE_ENV=production`, whatever `DEPLOY_ENV` says, so a production build can
never take it. `ADMIN_MFA_IMPLEMENTED` is a constant in code, not configuration; only the admin MFA stage sets it
to `true`, together with the real check. While the bypass is active the middleware logs a warning on every request.

Required tests (part of S2):

- Startup is refused for every refused combination in the table, including `NODE_ENV=production` with
  `DEPLOY_ENV` missing or set to development or test.
- With the admin API disabled, every admin path answers 404.
- With it enabled in development or test without the bypass, every admin route answers 403 `ADMIN_MFA_REQUIRED`,
  even for an admin.
- The middleware and startup give the same answer for every combination (the test calls the policy function
  through both).
- A route-table test fails if any admin route lacks `requireRole('ADMIN')` or `requireAdminMfa`, or has them in
  the wrong order.
- A seller route never accepts an admin session as a store member (D8).

Consequence: until the admin MFA stage, stores and products can be reviewed only in development and test. Staging
and production keep seller applications closed (section 6.1a) unless the owner approves D13 **and** the operator
command covers both seller and product review (6.6c).

### 6.6b Commission in this stage

| In this stage | In the payments stage |
|---|---|
| Admin sets the commission **rate** at approval (`commissionBps`, 0 to 10000, default 1000). The store can read its own rate | Commission **amounts** per store order (`seller_orders.commission_kobo`) |
| Checkout keeps copying the store's current rate onto each new store order (`seller_orders.commission_bps`, existing Phase 2 behaviour, unchanged) | Deductions, refunds of commission, seller balances, settlement and payouts |
| Changing the rate after approval: not offered in this stage (admin portal stage); a change would only affect new orders, because each store order keeps its snapshot | Bank details, KYC, tax |

Nothing in this stage writes `seller_orders.commission_kobo` or creates any balance or payout table. A test checks
that `commission_kobo` stays NULL on every store order after the whole seller suite.

### 6.6c Operator review command (only if D13 is approved)

D13 asks whether real stores may be approved in staging or production before the admin portal and its MFA exist.
If the owner says yes, approval happens through a command run on the server, never over the network. A command
that only reviews sellers is **not enough**: approved stores could then never get a product listed. So the command,
if built, covers the whole review lifecycle, with the same rules as the admin routes in 6.6:

| Group | Subcommands |
|---|---|
| Sellers | `list`, `show`, `approve` (checklist and commission rate as in 6.6), `reject`, `reopen`, `suspend`, `reinstate`, `close` |
| Products | `list` (review queue), `show`, `approve`, `reject`, `take-down` |

Rules:

- Run as `npm run seller:review -- <group> <subcommand> ...` on the API server or a host with the same database
  access. There is no HTTP endpoint.
- `--operator "<name>"` is required on every write, plus `--yes` (writes only preview without it, like
  `outbox:retry`).
- Each write uses the same service function as the matching admin route (same locks, checks, audit and outbox
  email), so the two paths cannot drift apart.
- Audit rows have `user_id` NULL and `meta.operator` = the given name and `meta.via = "operator-command"`.
- It reports its capabilities to `sellerLifecycleOperational()` (6.1a). If either group is missing, the function
  stays false and applications stay closed.

If D13 is not approved, the command is not built.

### 6.7 Rate limits and quotas

| Limit | Key | Value | Used by |
|---|---|---|---|
| `SELLER_APPLY` (new) | user | 3 / 24 h | application create and resubmit |
| `SELLER_READ` (new) | user | 300 / 1 min | all seller GETs |
| `SELLER_WRITE` (exists) | user | 60 / 1 min | product, store, member writes |
| `SELLER_STOCK` (new) | user | 120 / 1 min | stock adjustments, fulfilment |
| `SELLER_INVITE` (new) | user | 10 / 24 h | invitations |
| `ADMIN_WRITE` (exists) | user | 60 / 1 min | admin review routes |

All overridable per environment like today (`RATE_LIMIT_<NAME>`).

Quotas per store, kept in one settings file:

| Item | Limit |
|---|---|
| Products, any status except ARCHIVED | 1,000 |
| Variants per product | 100 |
| Colours per product | 20 |
| Sizes per product | 30 |
| Images per product | 8 (D4; corrected from 12 by Q1) |
| Members + usable invitations (open and not expired), combined | 10 |
| Stock per variant | 100,000 |

### 6.7a How quotas hold under parallel requests

Store-wide limits and per-product limits are protected by different locks:

| Limit | Counted | Lock that makes the count safe |
|---|---|---|
| Products per store (not ARCHIVED) | product create, restore (ARCHIVED → PENDING_REVIEW) | Store's `seller_quota_guards` row `FOR UPDATE` |
| Members + usable invitations per store (combined limit, 10) | invitation create, resend, accept; member removal frees a slot | Same quota guard row `FOR UPDATE` |
| Resubmissions per store | resubmit | Store row `FOR UPDATE` (a status change) |
| Variants, colours, sizes, images per product | creates on that product | Product row `FOR UPDATE` (exclusive; already taken by every product edit) |
| Stock per variant | adjustment | Variant row `FOR UPDATE` |

The store row itself stays `FOR SHARE` for these writes, so checkouts (which hold the store `FOR SHARE`) are never
blocked by quota checks. Checkouts and catalogue reads never touch `seller_quota_guards`. Two product creates for
the same store run one after the other: the second counts after the first has committed, and is refused at the
limit with 409 `QUOTA_REACHED`.

Required tests (S4 and S2): with the store one slot below each store-wide limit, 5 parallel requests of each kind
(product create, restore, invitation create, and a mix of invitation create and accept) leave exactly one success
and the count exactly at the limit; repeated 10 times.

### 6.8 Recent sign-in for sensitive store actions (only if D10 is approved)

D10 recommends asking the owner for their password again before actions that change who controls the store. If the
owner approves it:

| Item | Rule |
|---|---|
| Re-authenticate | `POST /auth/reauthenticate` with the account password, for the current session. Uses the existing login guard and rate limits (wrong passwords count as failed logins). On success sets `sessions.reauthenticated_at = clock_timestamp()` for that session only. Audit `reauthenticated` |
| Middleware | `requireRecentAuth(10 minutes)`: passes only if the current session's `reauthenticated_at` is less than 10 minutes before the request (strictly less: exactly 10 minutes is too old). Else 403 `REAUTH_REQUIRED` |
| Protected routes | Invitation create, resend and revoke; member role change; member removal; store close. Exactly these six routes, marked in 6.1 and 6.2 |
| Not protected | Invitation accept (the invited person is not acting on someone else's store), all reads, product, price, stock and fulfilment writes |
| Sessions | A new session (a fresh sign-in) starts with `reauthenticated_at` NULL. Refreshing tokens keeps the same session row, so it keeps the value, and the 10-minute window still applies. A password change or reset already ends other sessions (existing behaviour) |

A route-table test fails if any of the six routes lacks `requireRecentAuth`, or if any other seller route has it.
If D10 is not approved, none of this is built and the six routes keep only their permission checks.
