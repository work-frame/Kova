# ADR 0001: Drizzle ORM instead of Prisma

**Date:** 2026-12-10 · **Status:** Accepted (approved by project owner)

## Context
The brief proposed Prisma, "evaluate before committing". Prisma 6 and 7 both download a native
migration engine from binaries.prisma.sh at install time. The development workspace used to build
and test KOVA cannot reach that host, so Prisma code could not be run or tested before delivery.

## Decision
Use **Drizzle ORM 0.45** with **drizzle-kit 0.31** and the `pg` driver.

## Consequences
- Pure TypeScript, no downloaded binaries: works anywhere npm works (dev, CI, Docker).
- Schema lives in `backend/src/db/schema.ts`; `npm run db:generate` writes plain SQL migrations to
  `backend/drizzle/`, reviewed in code review and applied by `npm run db:migrate`.
- Queries stay type-checked; raw SQL is available (`sql` tag) for reports.
- Database rules (no negative stock, totals must add up, one default address) are enforced as
  Postgres constraints, not only in application code.
- Trade-off: smaller ecosystem than Prisma; no auto-generated admin UI (Drizzle Studio covers browsing).
