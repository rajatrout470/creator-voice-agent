-- Run once per database as an administrator, before migrations. Safe to run again.
-- Passwords are set separately, so that none are stored here.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_owner') THEN
    CREATE ROLE app_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_runtime') THEN
    CREATE ROLE app_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  -- Owns only the lookups that run before a tenant is known. Cannot log in or bypass RLS.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_resolver') THEN
    CREATE ROLE app_resolver NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO app_owner', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO app_runtime', current_database());
END $$;

-- Lets migrations hand functions over without inheriting the resolver's access.
GRANT app_resolver TO app_owner WITH INHERIT FALSE, SET TRUE;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO app_owner WITH GRANT OPTION;
GRANT USAGE ON SCHEMA public TO app_runtime, app_resolver;
