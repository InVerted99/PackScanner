-- PackScanner's tables in the shared Supabase project (accounts come from Flashtastic).
-- Run once as the postgres user (Supabase SQL editor or psql). Safe to run again.
-- Needs Flashtastic's migrations first (public.allowed_emails, public.profiles).

create schema if not exists packscanner;

create table if not exists packscanner.codes (
  id          uuid primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  fingerprint text not null,
  code_enc    bytea not null,
  note_enc    bytea,
  used        smallint not null default 0 check (used in (0, 1)),
  created_at  bigint not null,
  unique (user_id, fingerprint)
);
-- Added after launch: the collection a code is filed in (encrypted name, null = none).
alter table packscanner.codes add column if not exists collection_enc bytea;
create index if not exists codes_user on packscanner.codes (user_id, created_at desc);

-- Rate-limit counters (fixed windows), shared by every serverless instance. key = "<limit>:<client or user>".
create table if not exists packscanner.rate_limits (
  key      text primary key,
  hits     integer not null,
  reset_at bigint not null -- ms since epoch when this window ends
);

-- The PackScanner server logs in as this role. It can touch its own table and
-- the two lookups below, and nothing else in the Flashtastic database.
do $$ begin
  if not exists (select from pg_roles where rolname = 'packscanner_app') then
    create role packscanner_app nologin; -- the README's setup step gives it a password and login
  end if;
end $$;
grant usage on schema packscanner to packscanner_app;
grant select, insert, update, delete on packscanner.codes to packscanner_app;
grant select, insert, update, delete on packscanner.rate_limits to packscanner_app;

-- Sign-up pre-check, same messages as Flashtastic: is the email invited, is the username free?
create or replace function packscanner.signup_check(p_email text, p_username text)
returns table (invited boolean, username_taken boolean)
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.allowed_emails where email = lower(btrim(p_email))),
         exists (select 1 from public.profiles where username = lower(btrim(p_username)));
$$;

-- Owner of a live session, or null once it's signed out (incl. "sign out everywhere") or the account is gone.
create or replace function packscanner.session_user_id(p_session uuid)
returns uuid
language sql stable security definer set search_path = '' as $$
  select user_id from auth.sessions where id = p_session;
$$;

revoke all on function packscanner.signup_check(text, text) from public;
revoke all on function packscanner.session_user_id(uuid) from public;
grant execute on function packscanner.signup_check(text, text) to packscanner_app;
grant execute on function packscanner.session_user_id(uuid) to packscanner_app;
