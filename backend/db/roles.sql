-- KOVA database roles and grants for staging and production (docs/seller-portal.md section 4.1, "TRUNCATE").
--
-- Two roles with fixed names:
--   kova_owner  owns the tables and runs migrations (npm run db:migrate with DATABASE_URL as this role)
--   kova_app    the API connects as this role; it can read and write data but never change or remove ledger rows
--
-- Run as a superuser (or the database owner) with psql, AFTER every migration, because grants on tables only cover
-- tables that exist when it runs:
--   psql "$ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/roles.sql
-- Set the passwords separately (never in this file):
--   ALTER ROLE kova_owner PASSWORD '...';  ALTER ROLE kova_app PASSWORD '...';
--
-- The role names can be overridden for tests with -v owner_role=... -v app_role=... The tests apply the section
-- between the grant markers below to temporary, randomly named roles.
--
-- This file never creates or mentions the test-only reset role; staging and production startup refuse to run if it
-- exists (section 4.1).

\if :{?owner_role}
\else
  \set owner_role kova_owner
\endif
\if :{?app_role}
\else
  \set app_role kova_app
\endif

-- 1. Roles, created only if missing. Neither is a superuser, and the app role does not inherit privileges.
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT', :'owner_role')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'owner_role') \gexec
SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT', :'app_role')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_role') \gexec

-- 2. Database-level access. The owner creates the migrations schema ("drizzle"), so it needs CREATE.
SELECT format('GRANT CONNECT, CREATE ON DATABASE %I TO %I', current_database(), :'owner_role') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'app_role') \gexec

-- @grants-begin
-- 3. Schema and table privileges.
GRANT USAGE, CREATE ON SCHEMA public TO :"owner_role";
GRANT USAGE ON SCHEMA public TO :"app_role";
-- The app role must never be able to act as the owner (SET ROLE or membership)
REVOKE :"owner_role" FROM :"app_role";
-- Ordinary data: read and write, never TRUNCATE, never change the schema
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"app_role";
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM :"app_role";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_role";
-- The stock ledger: append-only for the API (section 4.1, control 1)
REVOKE UPDATE, DELETE, TRUNCATE ON public.inventory_movements FROM :"app_role";
GRANT SELECT, INSERT ON public.inventory_movements TO :"app_role";
-- Tables the owner creates later get ordinary read and write for the app; rerun this file after each migration so
-- table-specific revokes (like the ledger above) are applied again
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_role" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_role";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner_role" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO :"app_role";
-- @grants-end
