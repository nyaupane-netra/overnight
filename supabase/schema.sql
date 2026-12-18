-- Overnight: database setup for accounts, sync and the Apple Watch feed.
-- Paste all of this into Supabase: SQL Editor, New query, Run. Safe to run again.

-- 1. Each person's diary, settings and coach plan, as one JSON document.
create table if not exists public.user_data (
  user_id uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.user_data enable row level security;
drop policy if exists "read own data" on public.user_data;
drop policy if exists "add own data" on public.user_data;
drop policy if exists "change own data" on public.user_data;
drop policy if exists "remove own data" on public.user_data;
create policy "read own data" on public.user_data for select to authenticated using ((select auth.uid()) = user_id);
create policy "add own data" on public.user_data for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "change own data" on public.user_data for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "remove own data" on public.user_data for delete to authenticated using ((select auth.uid()) = user_id);

-- 2. A private sync code per person, which the iPhone Shortcut sends with each night.
create table if not exists public.sync_tokens (
  user_id uuid primary key references auth.users (id) on delete cascade,
  token text not null unique,
  created_at timestamptz not null default now()
);
alter table public.sync_tokens enable row level security;
drop policy if exists "read own token" on public.sync_tokens;
create policy "read own token" on public.sync_tokens for select to authenticated using ((select auth.uid()) = user_id);

-- 3. Sleep the Shortcut has sent, waiting for the app to pick it up.
create table if not exists public.watch_inbox (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  body text not null check (length(body) <= 200000),
  received_at timestamptz not null default now()
);
create index if not exists watch_inbox_user on public.watch_inbox (user_id, id);
alter table public.watch_inbox enable row level security;
drop policy if exists "read own inbox" on public.watch_inbox;
drop policy if exists "clear own inbox" on public.watch_inbox;
create policy "read own inbox" on public.watch_inbox for select to authenticated using ((select auth.uid()) = user_id);
create policy "clear own inbox" on public.watch_inbox for delete to authenticated using ((select auth.uid()) = user_id);

-- Make (or replace) the signed-in person's sync code. The old code stops working.
create or replace function public.rotate_sync_token()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  t text;
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  t := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.sync_tokens (user_id, token) values (auth.uid(), t)
  on conflict (user_id) do update set token = excluded.token, created_at = now();
  return t;
end;
$$;

-- Called by the iPhone Shortcut with the sync code and the night's sleep lines.
-- Needs no sign-in: the code itself says whose inbox it goes to.
create or replace function public.ingest_sleep(p_token text, p_body text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid;
  waiting integer;
begin
  select user_id into uid from public.sync_tokens where token = p_token;
  if uid is null then
    raise exception 'Unknown sync code. Copy it again from Overnight, Account.' using errcode = '28000';
  end if;
  if p_body is null or length(trim(p_body)) = 0 then
    return 0;
  end if;
  if length(p_body) > 200000 then
    raise exception 'Too much data in one go. Limit the Shortcut to the last 2 days.';
  end if;
  select count(*) into waiting from public.watch_inbox where user_id = uid;
  if waiting >= 200 then
    raise exception 'The inbox is full. Open Overnight to sync it.';
  end if;
  insert into public.watch_inbox (user_id, body) values (uid, p_body);
  return 1;
end;
$$;

revoke execute on function public.rotate_sync_token() from public, anon, authenticated;
grant execute on function public.rotate_sync_token() to authenticated;
revoke execute on function public.ingest_sleep(text, text) from public, anon, authenticated;
grant execute on function public.ingest_sleep(text, text) to anon; -- the Shortcut calls it with only the public key

-- Table access: signed-in people only (row level security above limits them to their own rows).
revoke all on public.user_data, public.sync_tokens, public.watch_inbox from anon;
revoke truncate, references, trigger on public.user_data, public.sync_tokens, public.watch_inbox from authenticated;
grant select, insert, update, delete on public.user_data to authenticated;
grant select on public.sync_tokens to authenticated;
grant select, delete on public.watch_inbox to authenticated;

-- Delete the signed-in person's account. Their data, sync code and inbox go with it (on delete cascade).
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;
  delete from auth.users where id = auth.uid();
end;
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
