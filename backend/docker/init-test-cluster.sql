-- postgres-test only (docker-compose.yml). Runs once on each start (the data is on tmpfs), as the bootstrap superuser.
-- The tests connect as kova, an ORDINARY role (docs/seller-portal.md section 4.1, step 1 review):
--   owns kova_test, so it can run the migrations and empty the tables between tests;
--   CREATEROLE, so the test setup can create the test-only reset role after its checks pass, and tests can create
--   temporary roles inside rolled-back transactions. Not a superuser, cannot create databases.
-- The tests never connect as the bootstrap superuser, but it is not locked: its password is in docker-compose.yml, so
-- a process on this machine could use it. The port is bound to 127.0.0.1 and the cluster holds only test data
-- (no database but kova_test and the built-ins).
CREATE ROLE kova LOGIN PASSWORD 'kova' NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE kova_test OWNER kova;
