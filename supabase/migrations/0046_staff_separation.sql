-- Staff and marketplace accounts are separate identities.
--
--   marketplace  buyers and sellers: the app, signed in by phone.
--   staff        WCP Markets people: the browser console (/admin) only, signed in by an
--                emailed code to a company address (@wcpmarkets.com). No phone.
--
-- The API enforces the split on every request (services/api/src/staff/identity.ts): a
-- staff token reaches only the console's endpoints, and a marketplace token never passes
-- a staff check. This migration keeps the data in the same shape:
--
--   1. staff_roles only accepts a staff-shaped account (company email, no phone), so a
--      buyer or seller can't be made staff — staff get their own account instead.
--   2. staff_alerts logs the emails that tell staff a case needs them (they used to be
--      pushes into the app's notification list, which mixed staff work with marketplace
--      news). One row per (staff member, event): a redelivered outbox poke sends nothing
--      twice.
--
-- Existing staff_roles rows are not touched here. A row on a marketplace account simply
-- stops granting anything (the API's check needs a staff identity); moving the admin role
-- to a staff account is a separate, deliberate step.

create or replace function public.staff_roles_require_staff_account() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  acct record;
begin
  select email, phone into acct from auth.users where id = new.user_id;
  if acct is null
     or coalesce(lower(acct.email), '') not like '%@wcpmarkets.com'
     or coalesce(acct.phone, '') <> '' then
    raise exception 'staff_roles: % is not a staff account (needs an @wcpmarkets.com email and no phone)', new.user_id
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists staff_roles_require_staff_account on public.staff_roles;
create trigger staff_roles_require_staff_account
  before insert or update of user_id on public.staff_roles
  for each row execute function public.staff_roles_require_staff_account();

create table if not exists public.staff_alerts (
  id          bigint generated always as identity primary key,
  staff_id    uuid not null references auth.users (id) on delete cascade,
  dedupe_key  text not null,
  deal_id     uuid,
  subject     text not null,
  body        text not null,
  status      text not null default 'pending',  -- pending | sent | mocked | failed
  detail      text,
  created_at  timestamptz not null default now(),
  unique (staff_id, dedupe_key)
);
alter table public.staff_alerts enable row level security;  -- API (service role) only
