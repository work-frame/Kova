# KOVA API

Node 22 · Express 5 · PostgreSQL 16 (Drizzle ORM) · Redis · Vitest

## First run

```bash
# from the repo root: start Postgres, Redis and Mailpit
docker compose up -d

cd backend
cp .env.example .env          # then set the two JWT secrets (openssl rand -hex 32)
npm install
npm run db:migrate            # create tables
npm run db:seed               # load the catalogue, admin and demo accounts
npm test                      # integration tests against kova_test
npm run dev                   # http://localhost:4000/api/v1  · docs: http://localhost:4000/api/docs
```

| Script | What it does |
|---|---|
| `db:generate` | After editing `src/db/schema.ts`, writes a new SQL migration to `drizzle/` |
| `db:migrate` | Applies pending migrations |
| `db:seed` | Loads development data (safe to repeat) |
| `db:reset` | Development only: wipe, migrate, seed |
| `db:studio` | Browse the database in the browser |

Email in development goes to Mailpit: http://localhost:8025
