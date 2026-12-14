-- Cadence backend (Supabase / Postgres): accounts, the plan each account
-- keeps, crew, the assistant's rate limit, and the optional visit counter.
--
-- Run this whole file in the project's SQL editor. It can be run again at any
-- time, for instance after pulling a newer version: nothing in it fails
-- because it already exists, and it never touches what people have saved.
--
-- The rest of the set-up (the project's address and key, sign-in email, the
-- addresses a sign-in link may return to) is in LAUNCH.md, step 3.
--
-- Two layers protect the data, and both are in this file:
--   grants    decide whether a person can reach a table at all. Supabase
--             projects differ here: many grant every new table to everyone,
--             people who are not signed in included, and leave the rest to
--             the policies; others grant nothing. So this file takes every
--             grant away and gives back, by name, at the end, exactly what
--             the app uses.
--   policies  (row level security) decide which rows. A plan is one row that
--             only its owner can read or write. A check-in the student shares
--             reaches their partners, and reaches a club only if it was made
--             for that club. Sizes and daily counts are limited, so one
--             account cannot crowd out or slow down everyone else.
-- Someone who is not signed in ("anon") can reach nothing but the counting
-- functions. An anonymous account (a guest, or the hidden account of someone
-- using the assistant with only a name) can keep its own week in
-- planner_state and be counted, and nothing else: Crew needs an account.

create extension if not exists pgcrypto;

create table if not exists profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null default '',
  color text not null default '#f97316',
  created_at timestamptz not null default now()
);

create table if not exists partnerships (
  user_a uuid not null references profiles on delete cascade,
  user_b uuid not null references profiles on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);

create table if not exists invites (
  code text primary key,
  owner uuid not null references profiles on delete cascade default auth.uid(),
  used_by uuid references profiles on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists clubs (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  kind text not null default 'club' check (kind in ('club', 'class')),
  code text not null unique,
  leader uuid references profiles on delete set null,
  commitment jsonb,
  created_at timestamptz not null default now()
);

create table if not exists club_members (
  club_id uuid not null references clubs on delete cascade,
  user_id uuid not null references profiles on delete cascade,
  role text not null default 'member' check (role in ('member', 'leader')),
  joined_at timestamptz not null default now(),
  primary key (club_id, user_id)
);

create table if not exists checkins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references profiles on delete cascade default auth.uid(),
  club_id uuid references clubs on delete set null,
  title text not null,
  kind text,
  color text,
  minutes int,
  feel text,
  note text,
  at timestamptz not null default now()
);
create index if not exists checkins_user_at on checkins (user_id, at desc);

create table if not exists kudos (
  checkin_id uuid not null references checkins on delete cascade,
  from_user uuid not null references profiles on delete cascade default auth.uid(),
  at timestamptz not null default now(),
  primary key (checkin_id, from_user)
);

create table if not exists nudges (
  id uuid primary key default gen_random_uuid(),
  from_user uuid not null references profiles on delete cascade default auth.uid(),
  to_user uuid not null references profiles on delete cascade,
  message text not null,
  at timestamptz not null default now(),
  seen boolean not null default false
);

create table if not exists club_posts (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references clubs on delete cascade,
  from_user uuid not null references profiles on delete cascade default auth.uid(),
  text text not null,
  at timestamptz not null default now()
);

-- Check-ins carry the time they were made as well as the time they are for
-- (which the student may set to earlier today), so daily limits can count them.
alter table checkins add column if not exists created_at timestamptz not null default now();

-- Limits on size, set well above anything the app sends (a name of 60
-- characters, a note of 120, a post of 280), so that no one account can make
-- other people's screens slow or fill the database.
alter table profiles drop constraint if exists profiles_sizes;
alter table profiles add constraint profiles_sizes check (char_length(name) <= 100 and char_length(color) <= 40);
alter table clubs drop constraint if exists clubs_sizes;
alter table clubs add constraint clubs_sizes check (char_length(name) <= 100 and char_length(code) <= 40
  and (commitment is null or (jsonb_typeof(commitment) = 'object' and octet_length(commitment::text) <= 4000)));
-- A club's goal is shown to every member and added to their plans, so it has
-- the shape the app reads (club_sessions below, crew.js weeklySessions): a
-- whole number of times a week from 1 to 7, a title that is text, and a big
-- day that is an object. "not valid" leaves clubs saved before this rule as
-- they are (the app reads those safely); every new or changed club follows it.
alter table clubs drop constraint if exists clubs_commitment_shape;
alter table clubs add constraint clubs_commitment_shape check (commitment is null or (
  (case when jsonb_typeof(commitment -> 'sessions') = 'number' then (commitment ->> 'sessions')::numeric in (1, 2, 3, 4, 5, 6, 7)
        else commitment -> 'sessions' is null end)
  and coalesce(jsonb_typeof(commitment -> 'title'), 'null') in ('string', 'null')
  and coalesce(jsonb_typeof(commitment -> 'event'), 'null') in ('object', 'null'))) not valid;
alter table invites drop constraint if exists invites_sizes;
alter table invites add constraint invites_sizes check (char_length(code) <= 20);
alter table checkins drop constraint if exists checkins_sizes;
alter table checkins add constraint checkins_sizes check (char_length(title) <= 200 and char_length(coalesce(note, '')) <= 1000
  and char_length(coalesce(kind, '')) <= 40 and char_length(coalesce(feel, '')) <= 40 and char_length(coalesce(color, '')) <= 40
  and (minutes is null or minutes between 0 and 1440));
alter table nudges drop constraint if exists nudges_sizes;
alter table nudges add constraint nudges_sizes check (char_length(message) <= 300);
alter table club_posts drop constraint if exists club_posts_sizes;
alter table club_posts add constraint club_posts_sizes check (char_length(text) <= 1000);

-- An index on each column that points at another table, so the lookups the
-- policies make, the app's lists (newest first), and removing an account
-- (which removes everything that points at it) stay quick as tables grow.
create index if not exists checkins_club_id on checkins (club_id);
-- The Crew feed asks for check-ins by these people and these clubs, newest
-- first (lib/sync.js), so it reads only theirs, not the whole table.
create index if not exists checkins_club_at on checkins (club_id, at desc);
create index if not exists club_members_user_id on club_members (user_id);
create index if not exists club_posts_club_at on club_posts (club_id, at desc);
create index if not exists club_posts_from_user on club_posts (from_user);
create index if not exists clubs_leader on clubs (leader);
create index if not exists invites_owner on invites (owner);
create index if not exists invites_used_by on invites (used_by);
create index if not exists kudos_from_user on kudos (from_user);
create index if not exists nudges_from_user on nudges (from_user);
create index if not exists nudges_to_user_at on nudges (to_user, at desc);
create index if not exists partnerships_user_b on partnerships (user_b);
create index if not exists checkins_user_created on checkins (user_id, created_at);

-- ------------------------------------------------------- a profile per account
-- Check-ins, invites, nudges and club membership all point at a person's
-- profile row, so the row has to exist before any of them can be written.
-- It is made here, by the database, when the account is made, instead of
-- relying on the app to remember. The app fills in the name afterwards.

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- Accounts that were made before this trigger existed.
insert into profiles (id) select id from auth.users on conflict (id) do nothing;

-- ------------------------------------------------------------------ helpers
-- security definer so policies can ask "who am I connected to?" without
-- recursing through club_members' own policy.

create or replace function my_club_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select club_id from club_members where user_id = auth.uid()
$$;

create or replace function is_connected(other uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select other = auth.uid()
    or exists (select 1 from partnerships where (user_a = auth.uid() and user_b = other) or (user_b = auth.uid() and user_a = other))
    or exists (select 1 from club_members where user_id = other and club_id in (select my_club_ids()))
$$;

-- Who may send someone a nudge: their partner, or the leader of a club they
-- are in (the teacher of a class). Being in the same club is not enough:
-- anyone with a class code could otherwise message every student in it under
-- any name.
create or replace function may_nudge(other uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from partnerships where (user_a = auth.uid() and user_b = other) or (user_b = auth.uid() and user_a = other))
    or exists (select 1 from club_members m join clubs c on c.id = m.club_id where m.user_id = other and c.leader = auth.uid())
$$;

-- ---------------------------------------------------------------- policies
-- (select auth.uid()) rather than auth.uid(): the same value, but worked out
-- once per request instead of once per row.

alter table profiles enable row level security;
alter table partnerships enable row level security;
alter table invites enable row level security;
alter table clubs enable row level security;
alter table club_members enable row level security;
alter table checkins enable row level security;
alter table kudos enable row level security;
alter table nudges enable row level security;
alter table club_posts enable row level security;

drop policy if exists "see connected profiles" on profiles;
create policy "see connected profiles" on profiles for select using (is_connected(id));
drop policy if exists "write own profile" on profiles;
create policy "write own profile" on profiles for insert with check (id = (select auth.uid()));
drop policy if exists "update own profile" on profiles;
create policy "update own profile" on profiles for update using (id = (select auth.uid()));

drop policy if exists "see own partnerships" on partnerships;
create policy "see own partnerships" on partnerships for select using ((select auth.uid()) in (user_a, user_b));
drop policy if exists "end own partnerships" on partnerships;
create policy "end own partnerships" on partnerships for delete using ((select auth.uid()) in (user_a, user_b));

drop policy if exists "see own invites" on invites;
create policy "see own invites" on invites for select using (owner = (select auth.uid()));
drop policy if exists "create invites" on invites;
create policy "create invites" on invites for insert with check (owner = (select auth.uid()));

drop policy if exists "see my clubs" on clubs;
create policy "see my clubs" on clubs for select using (id in (select my_club_ids()));
drop policy if exists "leaders edit clubs" on clubs;
create policy "leaders edit clubs" on clubs for update using (leader = (select auth.uid()));

drop policy if exists "see members of my clubs" on club_members;
create policy "see members of my clubs" on club_members for select using (club_id in (select my_club_ids()));
-- A member can leave. A leader leaves through leave_club(), which hands the
-- club on first, so a club is never left without one.
drop policy if exists "leave clubs" on club_members;
create policy "leave clubs" on club_members for delete using (
  user_id = (select auth.uid()) and club_id not in (select id from clubs where leader = (select auth.uid())));
-- A leader can take someone else out of their club. This reads clubs, not
-- club_members, so the policy does not read its own table.
drop policy if exists "leaders remove members" on club_members;
create policy "leaders remove members" on club_members for delete using (
  user_id <> (select auth.uid()) and club_id in (select id from clubs where leader = (select auth.uid())));

-- Your partners see every check-in you share. A club sees only the check-ins
-- for that club, so one club never sees what was meant for another, and only
-- while their author is still in it: someone who leaves or is taken out of a
-- club takes their check-ins out of its sight (as crew.js and the privacy
-- page say). Nothing stored changes, so rejoining shows them again.
drop policy if exists "see connected check-ins" on checkins;
create policy "see connected check-ins" on checkins for select using (
  user_id = (select auth.uid())
  or (club_id is not null and club_id in (select my_club_ids())
      and exists (select 1 from club_members m where m.club_id = checkins.club_id and m.user_id = checkins.user_id))
  or exists (select 1 from partnerships p
             where (p.user_a = (select auth.uid()) and p.user_b = checkins.user_id)
                or (p.user_b = (select auth.uid()) and p.user_a = checkins.user_id)));
-- Not dated more than a day ahead (a little room for a clock that is off).
drop policy if exists "share own check-ins" on checkins;
create policy "share own check-ins" on checkins for insert with check (
  user_id = (select auth.uid())
  and at <= now() + interval '1 day'
  and (club_id is null or club_id in (select my_club_ids())));
drop policy if exists "delete own check-ins" on checkins;
create policy "delete own check-ins" on checkins for delete using (user_id = (select auth.uid()));

drop policy if exists "see kudos on visible check-ins" on kudos;
create policy "see kudos on visible check-ins" on kudos for select using (exists (select 1 from checkins c where c.id = checkin_id));
drop policy if exists "give kudos" on kudos;
create policy "give kudos" on kudos for insert with check (from_user = (select auth.uid()) and exists (select 1 from checkins c where c.id = checkin_id));
drop policy if exists "take back kudos" on kudos;
create policy "take back kudos" on kudos for delete using (from_user = (select auth.uid()));

drop policy if exists "see my nudges" on nudges;
create policy "see my nudges" on nudges for select using ((select auth.uid()) in (from_user, to_user));
drop policy if exists "nudge connections" on nudges;
create policy "nudge connections" on nudges for insert with check (from_user = (select auth.uid()) and may_nudge(to_user));
drop policy if exists "mark nudges seen" on nudges;
create policy "mark nudges seen" on nudges for update using (to_user = (select auth.uid()));
drop policy if exists "clear my nudges" on nudges;
create policy "clear my nudges" on nudges for delete using (to_user = (select auth.uid()));

drop policy if exists "read club posts" on club_posts;
create policy "read club posts" on club_posts for select using (club_id in (select my_club_ids()));
drop policy if exists "post in my clubs" on club_posts;              -- the earlier rule, which let any member post
drop policy if exists "leaders post updates" on club_posts;
create policy "leaders post updates" on club_posts for insert with check (
  from_user = (select auth.uid()) and club_id in (select id from clubs where leader = (select auth.uid())));
-- Whoever posted an update can delete it: California asks that anyone under
-- 18 can remove what they posted (Business and Professions Code 22581).
drop policy if exists "delete own club posts" on club_posts;
create policy "delete own club posts" on club_posts for delete using (from_user = (select auth.uid()));

-- ------------------------------------------------------- anonymous accounts
-- Supabase's anonymous sign-in makes two kinds of account here: a guest
-- (Continue as Guest), whose week is saved in planner_state like an account's,
-- and the hidden account of someone using Cadence with only a name, which only
-- the assistant's server function uses, to count requests. Anonymous accounts
-- use the same database role as everyone else, so every Crew table also gets a
-- restrictive policy: whatever the other policies allow, only a registered
-- account gets anything (registered_account, below). planner_state lets a
-- guest keep its own row (see "planner sync").

create or replace function anonymous_account() returns boolean
language sql stable set search_path = public as $$
  select coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
$$;

-- ----------------------------------------------------------- registering
-- An account is registered once its owner has confirmed being 13 or older and
-- agreed to the terms (the box on Create Account, or "One more step" after a
-- first Google sign-in). Recorded here by complete_registration() only, never
-- written by anyone directly. Signing in again never asks.
create table if not exists registrations (
  user_id uuid primary key references auth.users on delete cascade,
  confirmed_at timestamptz not null default now(),
  policy text not null default '' check (char_length(policy) <= 40),
  from_guest boolean not null default false
);
alter table registrations enable row level security;
drop policy if exists "see own registration" on registrations;
create policy "see own registration" on registrations for select using (user_id = (select auth.uid()));

-- Accounts that had an email before this table existed ticked the box in an
-- older copy of Cadence, before their code was sent.
insert into registrations (user_id, confirmed_at, policy, from_guest)
select id, coalesce(email_confirmed_at, created_at), 'before', false from auth.users
where not coalesce(is_anonymous, false) and email_confirmed_at is not null and created_at < '2026-12-14'
on conflict (user_id) do nothing;

-- Registered, for the rules on every table: an account that has confirmed, or
-- one with an email (an older copy of Cadence asked for the box before it sent
-- the code, but does not record it). Not a guest, and not an account Google
-- made that has not answered "One more step".
create or replace function registered_account() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and not coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) and (
    exists (select 1 from registrations r where r.user_id = auth.uid())
    or coalesce((auth.jwt() -> 'app_metadata' -> 'providers') ? 'email', false))
$$;

create or replace function complete_registration(p_policy text default '', p_from_guest boolean default false) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  -- The account as it is now, not as the token says: a guest's token says
  -- "anonymous" for an hour after the guest got an email.
  if coalesce((select is_anonymous from auth.users where id = auth.uid()), true) then
    raise exception 'Add an email or Google to this guest week first.';
  end if;
  insert into registrations (user_id, policy, from_guest) values (auth.uid(), left(coalesce(p_policy, ''), 40), coalesce(p_from_guest, false))
  on conflict (user_id) do nothing;
end $$;

drop policy if exists "not for anonymous accounts" on profiles;
create policy "not for anonymous accounts" on profiles as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
drop policy if exists "not for anonymous accounts" on partnerships;
create policy "not for anonymous accounts" on partnerships as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
drop policy if exists "not for anonymous accounts" on invites;
create policy "not for anonymous accounts" on invites as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
drop policy if exists "not for anonymous accounts" on clubs;
create policy "not for anonymous accounts" on clubs as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
drop policy if exists "not for anonymous accounts" on club_members;
create policy "not for anonymous accounts" on club_members as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
drop policy if exists "not for anonymous accounts" on checkins;
create policy "not for anonymous accounts" on checkins as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
drop policy if exists "not for anonymous accounts" on kudos;
create policy "not for anonymous accounts" on kudos as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
drop policy if exists "not for anonymous accounts" on nudges;
create policy "not for anonymous accounts" on nudges as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
drop policy if exists "not for anonymous accounts" on club_posts;
create policy "not for anonymous accounts" on club_posts as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
-- planner_state gets the same policy where that table is made, further down:
-- a policy on a table that does not exist yet stops a first run of this file.

-- ------------------------------------------------------------ daily limits
-- How many of each thing one account may add in a day. Checked as each row
-- goes in, by the database, not in a policy: a policy that counted rows of
-- its own table would make Postgres refuse every insert ("infinite
-- recursion"). The times counted are filled in by the database (the grants
-- below do not let anyone set them), so they cannot be backdated. Generous
-- for real use: a teacher nudging three classes, a student checking in to
-- every activity.

create or replace function limit_per_day() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if tg_table_name = 'checkins' then
    select count(*) into n from checkins where user_id = new.user_id and created_at > now() - interval '1 day';
    if n >= 200 then raise exception 'That is as many check-ins as one day allows'; end if;
  elsif tg_table_name = 'nudges' then
    select count(*) into n from nudges where from_user = new.from_user and at > now() - interval '1 day';
    if n >= 300 then raise exception 'That is as many nudges as one day allows'; end if;
    select count(*) into n from nudges where from_user = new.from_user and to_user = new.to_user and at > now() - interval '1 day';
    if n >= 20 then raise exception 'That is enough nudges to one person for today'; end if;
  elsif tg_table_name = 'club_posts' then
    select count(*) into n from club_posts where from_user = new.from_user and at > now() - interval '1 day';
    if n >= 50 then raise exception 'That is as many updates as one day allows'; end if;
  elsif tg_table_name = 'invites' then
    select count(*) into n from invites where owner = new.owner and created_at > now() - interval '1 day';
    if n >= 100 then raise exception 'That is as many invite codes as one day allows'; end if;
    -- An invite lasts two weeks (accept_invite); older ones are only clutter.
    delete from invites where created_at < now() - interval '14 days';
  end if;
  return new;
end $$;

drop trigger if exists checkins_per_day on checkins;
create trigger checkins_per_day before insert on checkins for each row execute function limit_per_day();
drop trigger if exists nudges_per_day on nudges;
create trigger nudges_per_day before insert on nudges for each row execute function limit_per_day();
drop trigger if exists club_posts_per_day on club_posts;
create trigger club_posts_per_day before insert on club_posts for each row execute function limit_per_day();
drop trigger if exists invites_per_day on invites;
create trigger invites_per_day before insert on invites for each row execute function limit_per_day();

-- -------------------------------------------------------------------- rpcs

-- An invite is removed as it is used, in the same step that reads it, so it
-- works once even if two people try it at the same moment, and does not come
-- back to life if the person who used it later deletes their account.
create or replace function accept_invite(invite_code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare inviter uuid;
begin
  if auth.uid() is null or anonymous_account() then raise exception 'Sign in with an email to add a partner'; end if;
  -- An invite lasts two weeks, so an old code left in a group chat stops working.
  delete from invites where code = invite_code and owner <> auth.uid() and created_at > now() - interval '14 days'
  returning owner into inviter;
  if inviter is null then
    if exists (select 1 from invites where code = invite_code and owner = auth.uid()) then raise exception 'That''s your own invite code'; end if;
    raise exception 'That invite code is invalid, already used, or more than two weeks old';
  end if;
  insert into partnerships (user_a, user_b) values (least(inviter, auth.uid()), greatest(inviter, auth.uid())) on conflict do nothing;
  return inviter;
end $$;

-- A club's code is how people join it, so it must not be guessable: the
-- name's first letters, then six characters drawn from the database's secure
-- random source. That is about a billion codes for any one club name. The
-- characters leave out I, O, 0 and 1, which are easy to mix up when read out.
create or replace function create_club(club_name text, club_kind text, club_commitment jsonb) returns clubs
language plpgsql security definer set search_path = public as $$
declare
  new_club clubs;
  letters constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  prefix text := coalesce(nullif(upper(regexp_replace(left(club_name, 5), '[^A-Za-z]', '', 'g')), ''), 'CLUB');
  random_bytes bytea;
  suffix text;
begin
  if auth.uid() is null or anonymous_account() then raise exception 'Sign in with an email to start a club'; end if;
  if (select count(*) from clubs where leader = auth.uid() and created_at > now() - interval '1 day') >= 20 then
    raise exception 'That is as many new clubs as one person can start in a day';
  end if;
  for attempt in 1..5 loop
    random_bytes := uuid_send(gen_random_uuid());      -- the first six bytes of a new uuid are random
    suffix := '';
    for i in 0..5 loop
      suffix := suffix || substr(letters, get_byte(random_bytes, i) % 32 + 1, 1);
    end loop;
    begin
      insert into clubs (name, kind, code, leader, commitment)
      values (club_name, coalesce(club_kind, 'club'), prefix || '-' || suffix, auth.uid(), club_commitment)
      returning * into new_club;
      exit;
    exception when unique_violation then
      if attempt = 5 then raise; end if;             -- five clashes in a row would mean something else is wrong
    end;
  end loop;
  insert into club_members (club_id, user_id, role) values (new_club.id, auth.uid(), 'leader');
  return new_club;
end $$;

-- A leader can give the club a new code when the old one has spread too far.
-- The old code stops working at once; people already in the club stay in.
-- Leaving a club, for members and leaders alike. A leader's club passes to
-- the member who joined it earliest; a class (whose leader is the teacher),
-- or a club with no one else in it, is removed, as when a leader deletes
-- their account.
create or replace function leave_club(target uuid) returns void
language plpgsql security definer set search_path = public as $$
declare club_kind text; heir uuid;
begin
  if auth.uid() is null or anonymous_account() then raise exception 'Sign in with an email to use clubs'; end if;
  if not exists (select 1 from club_members where club_id = target and user_id = auth.uid()) then
    raise exception 'You are not in that club';
  end if;
  select kind into club_kind from clubs where id = target and leader = auth.uid();
  if found then
    if club_kind = 'club' then
      select user_id into heir from club_members
      where club_id = target and user_id <> auth.uid() order by joined_at, user_id limit 1;
    end if;
    if heir is null then
      delete from clubs where id = target;
      return;
    end if;
    update clubs set leader = heir where id = target;
    update club_members set role = 'leader' where club_id = target and user_id = heir;
  end if;
  delete from club_members where club_id = target and user_id = auth.uid();
end $$;

create or replace function rotate_club_code(target uuid) returns text
language plpgsql security definer set search_path = public as $$
declare
  letters constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  club_name text;
  prefix text;
  random_bytes bytea;
  suffix text;
  new_code text;
begin
  if auth.uid() is null or anonymous_account() then raise exception 'Sign in with an email to change a club code'; end if;
  select name into club_name from clubs where id = target and leader = auth.uid();
  if club_name is null then raise exception 'Only the club leader can change its code'; end if;
  prefix := coalesce(nullif(upper(regexp_replace(left(club_name, 5), '[^A-Za-z]', '', 'g')), ''), 'CLUB');
  for attempt in 1..5 loop
    random_bytes := uuid_send(gen_random_uuid());
    suffix := '';
    for i in 0..5 loop
      suffix := suffix || substr(letters, get_byte(random_bytes, i) % 32 + 1, 1);
    end loop;
    begin
      update clubs set code = prefix || '-' || suffix where id = target returning code into new_code;
      exit;
    exception when unique_violation then
      if attempt = 5 then raise; end if;
    end;
  end loop;
  return new_code;
end $$;

-- Wrong codes are counted, 20 a day per account, so codes cannot be guessed
-- by trying many: a club shows its members' names and check-ins. A wrong code
-- returns null rather than raising an error, because an error would undo the
-- row that counts it.
create table if not exists join_attempts (
  user_id uuid not null,
  at timestamptz not null default now()
);
create index if not exists join_attempts_user_at on join_attempts (user_id, at);
alter table join_attempts enable row level security;

create or replace function join_club(club_code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare target uuid;
begin
  if auth.uid() is null or anonymous_account() then raise exception 'Sign in with an email to join a club'; end if;
  if (select count(*) from join_attempts where user_id = auth.uid() and at > now() - interval '1 day') >= 20 then
    raise exception 'Too many wrong codes today. Check the code with your leader and try again tomorrow.';
  end if;
  delete from join_attempts where at < now() - interval '2 days';
  select id into target from clubs where code = club_code;
  if target is null then
    insert into join_attempts (user_id) values (auth.uid());
    return null;
  end if;
  insert into club_members (club_id, user_id) values (target, auth.uid()) on conflict do nothing;
  return target;
end $$;

-- A club's weekly target, from 1 to 7 times. Whatever a leader stores, this
-- gives a number, so a bad value cannot stop the club from loading.
create or replace function club_sessions(commitment jsonb) returns numeric
language sql immutable set search_path = public as $$
  select case when jsonb_typeof(commitment -> 'sessions') = 'number'
              then least(greatest((commitment ->> 'sessions')::numeric, 1), 7) else 1 end
$$;

-- Weekly progress: check-ins shared to a club in the week from week_start,
-- against the club's target.
create or replace function club_members_progress(target_club uuid, week_start timestamptz)
returns table (user_id uuid, name text, color text, week_pct numeric, streak int)
language sql stable security definer set search_path = public as $$
  select m.user_id, p.name, p.color,
         least(1, count(c.id)::numeric / club_sessions(cl.commitment)),
         0
  from club_members m
  join clubs cl on cl.id = m.club_id
  join profiles p on p.id = m.user_id
  left join checkins c on c.user_id = m.user_id and c.club_id = m.club_id
                      and c.at >= week_start and c.at < week_start + interval '7 days'
  where m.club_id = target_club and target_club in (select my_club_ids()) and m.user_id <> auth.uid()
  group by m.user_id, p.name, p.color, cl.commitment
$$;

-- The team ring is the average over the club's members, the person looking
-- included. The leader is left out: in a class that is the teacher, who does
-- not check in.
create or replace function my_club_overview(week_start timestamptz)
returns table (id uuid, name text, kind text, role text, code text, commitment jsonb, member_count int, team_pct numeric)
language sql stable security definer set search_path = public as $$
  select cl.id, cl.name, cl.kind, me.role, cl.code, cl.commitment,
         (select count(*)::int from club_members where club_id = cl.id),
         coalesce((select avg(least(1, (select count(*) from checkins c
                                        where c.user_id = m.user_id and c.club_id = cl.id
                                          and c.at >= week_start and c.at < week_start + interval '7 days')::numeric
                                       / club_sessions(cl.commitment)))
                   from club_members m where m.club_id = cl.id and m.role = 'member'), 0)
  from clubs cl
  join club_members me on me.club_id = cl.id and me.user_id = auth.uid()
$$;

create or replace view partner_overview with (security_invoker = true) as
  select case when pt.user_a = auth.uid() then pt.user_b else pt.user_a end as partner_id,
         p.name, p.color, pt.created_at::date as since,
         (select array_agg(distinct c.title) from checkins c where c.user_id = p.id and c.at > now() - interval '30 days') as sharing,
         null::numeric as week_pct, 0 as streak,
         (select max(c.at) from checkins c where c.user_id = p.id) as last_at
  from partnerships pt
  join profiles p on p.id = case when pt.user_a = auth.uid() then pt.user_b else pt.user_a end
  where auth.uid() in (pt.user_a, pt.user_b);


-- ------------------------------------------------------------ planner sync
-- One row per account holding the plan itself, so the Chrome extension and the
-- website show the same week. Owner-only in every direction.

create table if not exists planner_state (
  user_id uuid primary key references auth.users on delete cascade default auth.uid(),
  data jsonb not null,
  updated_at timestamptz not null default now()
);

alter table planner_state enable row level security;
-- Like every other table people write to, a size limit: far above any real
-- plan (a busy term is tens of kilobytes), so one account cannot fill the
-- database. "not valid" leaves plans saved before this rule as they are.
alter table planner_state drop constraint if exists planner_state_size;
alter table planner_state add constraint planner_state_size check (pg_column_size(data) <= 5000000) not valid;

drop policy if exists "read own plan" on planner_state;
create policy "read own plan" on planner_state for select using (user_id = (select auth.uid()));
drop policy if exists "create own plan" on planner_state;
create policy "create own plan" on planner_state for insert with check (user_id = (select auth.uid()));
drop policy if exists "update own plan" on planner_state;
create policy "update own plan" on planner_state for update using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "delete own plan" on planner_state;
create policy "delete own plan" on planner_state for delete using (user_id = (select auth.uid()));
-- A guest (an anonymous account, Continue as Guest) keeps its own week here
-- like an account does. An account Google made that has not yet confirmed
-- 13 or older keeps nothing until it does.
drop policy if exists "not for anonymous accounts" on planner_state;
drop policy if exists "guests and registered accounts" on planner_state;
create policy "guests and registered accounts" on planner_state as restrictive to authenticated
  using ((select anonymous_account()) or (select registered_account())) with check ((select anonymous_account()) or (select registered_account()));

-- A guest costs nothing to make, so a guest's week is held to a smaller size,
-- and the number of new guest weeks in a day is capped, so made-up guests
-- cannot fill the database. Unused guests are tidied away now and then.
create or replace function guest_plan_limits() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce((select is_anonymous from auth.users where id = new.user_id), false) then
    if pg_column_size(new.data) > 1000000 then
      raise exception 'That is larger than a guest week can save. Create an account to keep a week this large.';
    end if;
    if tg_op = 'INSERT' and (select count(*) from auth.users u where u.is_anonymous and u.created_at > now() - interval '1 day'
                              and exists (select 1 from planner_state p where p.user_id = u.id)) >= 3000 then
      raise exception 'Too many guest weeks were started today. Yours is safe in this browser; try again tomorrow, or create an account.';
    end if;
    if random() < 0.02 then perform tidy_accounts(); end if;
  end if;
  return new;
end $$;
drop trigger if exists planner_state_guest_limits on planner_state;
create trigger planner_state_guest_limits before insert or update on planner_state for each row execute function guest_plan_limits();

-- ----------------------------------------------------- assistant rate limit
-- netlify/functions/agent.mjs calls bump_agent_usage() with the student's own
-- token before every model request. These tables have row level security on
-- and no policies, so nobody can read or reset a count directly; the
-- functions are the only way in.
--
-- What is counted is questions: a request that starts from something the
-- student typed. One question can take a few more requests while the model
-- uses tools (is_step), and those are counted separately, up to six for
-- every question asked that day, so they cannot be used to ask for free. An email
-- account gets 60 questions a day; a hidden anonymous account (a student
-- using Cadence with only a name) gets 15, because a new one costs nothing.
-- Each count stops one past its limit, so calling this over and over cannot
-- push the day's total up. The day starts at midnight Pacific time, not UTC,
-- which was 5pm in California and 8pm in New York, in the middle of homework.
--
-- It returns this account's questions today (mine), everyone's (total), this account's limit (cap), the questions from anonymous accounts today
-- (anon_total; the server keeps those to a share of the total, so throwaway
-- accounts cannot use up everyone's day), whether a step is still allowed,
-- and a ticket. When the model then fails (busy, down, too slow), the server
-- hands the ticket to refund_agent_usage() and the question is given back.
-- The ticket never leaves the server, so a student cannot refund a question
-- that reached the model.
--
-- user_id is deliberately not a foreign key. A count row is an id and a
-- number, it is removed soon after its day, and keeping it when an account is
-- deleted is what stops delete-and-sign-up-again from resetting the day.

create table if not exists agent_usage (
  user_id uuid not null,
  day date not null default current_date,
  count int not null default 0,
  primary key (user_id, day)
);
alter table agent_usage add column if not exists steps int not null default 0;
alter table agent_usage enable row level security;

-- The day's totals in one row per kind of account (email, anonymous), so the
-- check on every request reads a few rows instead of adding up every account.
create table if not exists agent_usage_total (
  day date not null,
  kind text not null check (kind in ('email', 'anonymous')),
  questions bigint not null default 0,
  primary key (day, kind)
);
alter table agent_usage_total enable row level security;

create table if not exists agent_usage_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  day date not null,
  step boolean not null,
  kind text not null,
  counted boolean not null,
  at timestamptz not null default now()
);
alter table agent_usage_tickets enable row level security;

-- Guests (anonymous accounts) nobody uses any more: 180 days after the last
-- use for a guest with a week saved, 30 days for one without (the hidden
-- account of someone using the assistant with only a name). Supabase does not
-- remove them itself. "Use" is the latest of signing in, renewing a session
-- and saving: Supabase leaves last_sign_in_at alone when a session is renewed,
-- so on its own it would remove guests who open Cadence every day. Only
-- anonymous accounts, never one with an email or Google. A browser whose guest
-- was removed still has its week, and saves it to a new guest.
create or replace function tidy_accounts() returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from auth.users u
  where u.is_anonymous and u.id is distinct from auth.uid()
    and greatest(u.created_at, u.last_sign_in_at,
          (select max(greatest(s.updated_at, s.refreshed_at at time zone 'UTC')) from auth.sessions s where s.user_id = u.id),
          (select max(p.updated_at) from planner_state p where p.user_id = u.id))
      < now() - case when exists (select 1 from planner_state p where p.user_id = u.id) then interval '180 days' else interval '30 days' end;
end $$;

drop function if exists bump_agent_usage();
create or replace function bump_agent_usage(is_step boolean default false)
returns table (mine int, total bigint, cap int, anon_account boolean, anon_total bigint, steps_ok boolean, ticket uuid)
language plpgsql security definer set search_path = public as $$
declare
  today date := (now() at time zone 'America/Los_Angeles')::date;
  anon boolean := coalesce(anonymous_account(), false);
  who text := case when anon then 'anonymous' else 'email' end;
  lim int := case when anon then 15 else 60 end;
  before_q int; before_s int; n int; s int; counted boolean; t uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  -- Housekeeping about once in a hundred requests rather than on every one:
  -- counts and tickets from earlier days, and guests nobody has used for a
  -- long time (tidy_accounts).
  if random() < 0.01 then
    delete from agent_usage where day < today - 1;
    delete from agent_usage_total where day < today - 7;
    delete from agent_usage_tickets where at < now() - interval '1 hour';
    perform tidy_accounts();
  end if;

  -- The day's row is made if it is not there, then locked while it is read,
  -- so two requests at the same moment are counted one after the other.
  -- Read without the lock, both could decide they were counted when only one
  -- was, and their two refunds then took the count below where it started:
  -- an account could reset its own limit by asking many times at once.
  insert into agent_usage (user_id, day, count, steps) values (auth.uid(), today, 0, 0)
    on conflict (user_id, day) do nothing;
  select a.count, a.steps into before_q, before_s from agent_usage a
    where a.user_id = auth.uid() and a.day = today for update;
  before_q := coalesce(before_q, 0);
  before_s := coalesce(before_s, 0);
  -- A step is allowed only while there have been fewer than six for every
  -- question asked today: steps follow questions, so they cannot stand in
  -- for them (a request is a step when the student's side of it is only
  -- tool results, which a client could send without asking anything).
  counted := case when is_step then before_s < before_q * 6 else before_q <= lim end;
  update agent_usage set
    count = case when is_step or before_q > lim then before_q else before_q + 1 end,
    steps = case when is_step and before_s < before_q * 6 then before_s + 1 else before_s end
  where user_id = auth.uid() and day = today
  returning count, steps into n, s;

  -- Only a question that was counted moves the day's total, and only what was
  -- counted gets a ticket to give it back: a ticket for nothing could not be
  -- used, and made one row per call for anyone calling this in a loop.
  if counted and not is_step then
    insert into agent_usage_total as g (day, kind, questions) values (today, who, 1)
    on conflict (day, kind) do update set questions = g.questions + 1;
  end if;
  if counted then
    insert into agent_usage_tickets (user_id, day, step, kind, counted)
      values (auth.uid(), today, is_step, who, true) returning id into t;
  end if;

  return query select n,
    (select coalesce(sum(g.questions), 0)::bigint from agent_usage_total g where g.day = today),
    lim, anon,
    (select coalesce(sum(g.questions), 0)::bigint from agent_usage_total g where g.day = today and g.kind = 'anonymous'),
    case when is_step then counted else true end, t;
end $$;

-- Gives back what one bump counted, when the model failed to answer. Only
-- the account that made the ticket can use it, only once, and only for two
-- minutes.
create or replace function refund_agent_usage(ticket_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare tk agent_usage_tickets;
begin
  if auth.uid() is null then return; end if;
  delete from agent_usage_tickets
  where id = ticket_id and user_id = auth.uid() and at > now() - interval '2 minutes'
  returning * into tk;
  if tk.id is null or not tk.counted then return; end if;
  update agent_usage set
    count = case when tk.step then count else greatest(count - 1, 0) end,
    steps = case when tk.step then greatest(steps - 1, 0) else steps end
  where user_id = auth.uid() and day = tk.day;
  if not tk.step then
    update agent_usage_total set questions = greatest(questions - 1, 0) where day = tk.day and kind = tk.kind;
  end if;
end $$;


-- ------------------------------------------------------------ visit counts
-- Optional, and off unless site.countVisits is true in src/config.js. When a
-- link to the site carries a label (utm_source and friends), the site asks
-- netlify/functions/visit.mjs to add one to that label's count for the day.
--
-- A row is three short labels, a date and a number. There is no visitor in
-- it: no ip address, no account, no cookie, no user agent. Row level security
-- is on with no policies, so the count can only be added to through the
-- function below and only read by the project owner (the SQL editor, or the
-- Table editor in the Supabase dashboard).
--
-- The function is open to "anon" because a visitor has no account. So that an
-- open function cannot be used to fill the table, a day holds at most 200
-- different labels; anything past that is added to one row called "other".
-- Rows older than 400 days are removed.

create table if not exists visit_counts (
  day date not null default current_date,
  source text not null default '',
  medium text not null default '',
  campaign text not null default '',
  count int not null default 0,
  primary key (day, source, medium, campaign)
);

alter table visit_counts enable row level security;

create or replace function count_visit(p_source text, p_medium text, p_campaign text) returns void
language plpgsql security definer set search_path = public as $$
declare
  s text := coalesce(p_source, '');
  m text := coalesce(p_medium, '');
  c text := coalesce(p_campaign, '');
begin
  -- The same rule the server function applies, repeated here because this
  -- function can also be called directly with the public key.
  if s !~ '^[a-z0-9_-]{0,40}$' or m !~ '^[a-z0-9_-]{0,40}$' or c !~ '^[a-z0-9_-]{0,40}$' then
    raise exception 'bad label';
  end if;
  if s = '' and m = '' and c = '' then raise exception 'no label'; end if;

  delete from visit_counts where day < current_date - 400;

  if not exists (select 1 from visit_counts v where v.day = current_date and v.source = s and v.medium = m and v.campaign = c)
     and (select count(*) from visit_counts v where v.day = current_date) >= 200 then
    s := 'other'; m := ''; c := '';
  end if;

  insert into visit_counts as v (day, source, medium, campaign, count) values (current_date, s, m, c, 1)
  on conflict (day, source, medium, campaign) do update set count = v.count + 1;
end $$;


-- ------------------------------------------------------------- usage counts
-- Anonymous counts of use, so the person who runs Cadence can see whether
-- people come back and whether they get as far as having work in a plan. Only
-- when site.countUsage is true in src/config.js (see lib/metrics.js).
--
-- A row is: a random ID made by one browser, a day, and one of a few words
-- (active, onboarded, has_work, checked_in, connected). The ID is not the
-- account, the name, the email or anything else, and is made again if the
-- person turns usage counts off. No IP address, cookie, page, title or message
-- is ever kept, and nothing comes from email. The day is the server's, not the
-- browser's. Rows older than 400 days are deleted.
--
-- Anyone can send these, so the numbers are estimates, not a meter. What stops
-- abuse is that a request can only add one of five words for one ID for one
-- day, and that the table is capped per day.

-- Cadence's reporting day: a calendar day in Pacific time, the same day the
-- assistant's limit uses. Before December 13, 2026 the counts used the UTC day,
-- which starts at 4pm in California; those rows are kept as they were.
create or replace function report_day(at timestamptz default now()) returns date
language sql stable set search_path = public as $$
  select (at at time zone 'America/Los_Angeles')::date
$$;

create table if not exists usage_events (
  install_id uuid not null,
  day date not null default current_date,
  event text not null check (event in ('active', 'onboarded', 'has_work', 'checked_in', 'connected')),
  primary key (install_id, day, event)
);
create index if not exists usage_events_day_event on usage_events (day, event);
alter table usage_events alter column day set default report_day();

alter table usage_events enable row level security;

-- The day is the one the browser counted it for (lib/metrics.js reportDay),
-- which may be yesterday for a count sent just after midnight; any other day,
-- or none (older copies), is today.
drop function if exists record_usage(uuid, text);
create or replace function record_usage(p_id uuid, p_event text, p_day date default null) returns void
language plpgsql security definer set search_path = public as $$
declare d date := case when p_day between report_day() - 1 and report_day() then p_day else report_day() end;
begin
  if p_id is null then raise exception 'no id'; end if;
  if p_event not in ('active', 'onboarded', 'has_work', 'checked_in', 'connected') then raise exception 'bad event'; end if;

  delete from usage_events where day < current_date - 400;

  -- A milestone is counted once per ID, on the first day it is seen.
  if p_event <> 'active' and exists (select 1 from usage_events u where u.install_id = p_id and u.event = p_event) then return; end if;
  -- A day's rows are capped, and so is the whole table (by the planner's own
  -- estimate of its rows, which costs nothing to read), so a flood of made-up
  -- IDs cannot fill the database: about 20,000 a day is 4,000 people using
  -- Cadence that day. Raise both if Cadence grows past them.
  if (select reltuples from pg_class where oid = 'public.usage_events'::regclass) >= 500000 then return; end if;
  if (select count(*) from usage_events u where u.day = d) >= 20000 then return; end if;

  insert into usage_events (install_id, day, event) values (p_id, d, p_event) on conflict do nothing;
end $$;

-- Someone who turns usage counts off, or deletes their data, takes their rows
-- with them. The ID is a random secret held by their browser, so knowing it is
-- the permission.
create or replace function forget_usage(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_id is null then raise exception 'no id'; end if;
  delete from usage_events where install_id = p_id;
  delete from ux_events where install_id = p_id;
  delete from ux_quota where install_id = p_id;
end $$;


-- ------------------------------------------------------ how the app is used
-- With the same random ID as the counts above, and only after the same
-- agreement: which screen is open and for how long it is used, which control
-- is pressed (by its name in Cadence's code, never what was typed or where on
-- the screen), presses on things that are not controls, quick repeated
-- presses, how far setup and the tour get, errors (their kind and the place in
-- Cadence's code), and how long Cadence's own requests take. See
-- src/panel/insight.js, which decides what is recorded, and lib/metrics.js,
-- which sends it.
--
-- A row is: the random ID, a random ID for the visit (new each time the app is
-- opened), its order in the visit, the server's time, a kind from a fixed
-- list, a name made of code characters only, the screen it happened on, and a
-- number (milliseconds, a count, or a step). Rows older than 180 days are
-- deleted. Nothing from email: Cadence's email screens are never recorded.

create table if not exists ux_events (
  install_id uuid not null,
  session_id uuid not null,
  seq integer not null check (seq between 0 and 100000),
  at timestamptz not null default now(),
  kind text not null check (kind in ('screen', 'click', 'dead_click', 'rage_click', 'step', 'error', 'timing', 'session', 'milestone')),
  name text not null check (name ~ '^[a-z0-9][a-z0-9_.:-]{0,79}$'),
  screen text check (screen is null or screen ~ '^[a-z0-9][a-z0-9_.:-]{0,79}$'),
  value integer check (value is null or value between 0 and 2000000000),
  primary key (install_id, session_id, seq)
);
create index if not exists ux_events_at on ux_events (at);
create index if not exists ux_events_kind_name on ux_events (kind, name);

-- How many rows each ID, and everyone together (the all-zero ID), has added
-- today, so one browser, or a flood of made-up IDs, cannot fill the table.
create table if not exists ux_quota (
  day date not null default current_date,
  install_id uuid not null,
  n integer not null default 0,
  primary key (day, install_id)
);

alter table ux_events enable row level security;
alter table ux_quota enable row level security;

-- Adds up to 50 records for one ID and one visit. A record that is not one of
-- the shapes above is dropped and the rest are kept.
create or replace function record_events(p_id uuid, p_session uuid, p_events jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  e jsonb;
  everyone constant uuid := '00000000-0000-0000-0000-000000000000';
  mine integer; total integer; room integer; added integer := 0; got integer;
begin
  if p_id is null or p_session is null or p_id = everyone then raise exception 'no id'; end if;
  if jsonb_typeof(p_events) is distinct from 'array' or jsonb_array_length(p_events) > 50 then raise exception 'bad batch'; end if;

  delete from ux_events where at < now() - interval '180 days';
  delete from ux_quota where day < current_date - 2;

  -- Capped for each ID and for everyone each day, and for the whole table
  -- (by the planner's own estimate of its rows, which costs nothing to read),
  -- so a flood of made-up IDs cannot fill the database: at most about 100 MB
  -- of rows. Raise these if Cadence grows past them.
  if (select reltuples from pg_class where oid = 'public.ux_events'::regclass) >= 500000 then return; end if;
  select coalesce((select n from ux_quota where day = current_date and install_id = p_id), 0) into mine;
  select coalesce((select n from ux_quota where day = current_date and install_id = everyone), 0) into total;
  room := least(3000 - mine, 100000 - total);
  if room <= 0 then return; end if;

  for e in select value from jsonb_array_elements(p_events) loop
    exit when added >= room;
    if jsonb_typeof(e) is distinct from 'object' then continue; end if;
    begin
      insert into ux_events (install_id, session_id, seq, kind, name, screen, value)
      values (p_id, p_session, (e->>'q')::integer, e->>'k', e->>'n', nullif(e->>'s', ''), (e->>'v')::integer)
      on conflict do nothing;
      get diagnostics got = row_count;
      added := added + got;
    exception when others then null;
    end;
  end loop;

  if added > 0 then
    insert into ux_quota as q (day, install_id, n) values (current_date, p_id, added), (current_date, everyone, added)
    on conflict (day, install_id) do update set n = q.n + excluded.n;
  end if;

  -- A visit starting is use that day, so an install with a visit on a day is
  -- always counted active that day, even when its own count did not arrive.
  if exists (select 1 from jsonb_array_elements(p_events) e where jsonb_typeof(e) = 'object' and e ->> 'k' = 'session' and e ->> 'n' = 'start') then
    perform record_usage(p_id, 'active', report_day());
  end if;
end $$;


-- --------------------------------------------------- the sign-up screen
-- Before anyone has agreed to anything, so with no ID of any kind: how many
-- times a day the sign-up screen was shown, typed in, sent, and got someone
-- in. A row is a day, one of those four names, and a number. Kept 400 days.

create table if not exists funnel_counts (
  day date not null default current_date,
  name text not null,
  count integer not null default 0,
  primary key (day, name)
);
alter table funnel_counts enable row level security;
alter table funnel_counts alter column day set default report_day();
-- The names: the sign-up screen's four (copies of Cadence before Dec 13, 2026,
-- once per page load), and the way in (once per browser in 30 days).
alter table funnel_counts drop constraint if exists funnel_counts_name_check;
alter table funnel_counts add constraint funnel_counts_name_check check (name in ('signin:shown', 'signin:started', 'signin:submitted', 'signin:done',
  'auth:seen', 'auth:create', 'auth:typed', 'auth:sent', 'auth:made', 'auth:guest', 'auth:guest-made', 'auth:signin', 'auth:signed-in'));

create or replace function count_steps(p_names text[]) returns void
language plpgsql security definer set search_path = public as $$
declare s text;
begin
  if p_names is null or coalesce(array_length(p_names, 1), 0) not between 1 and 10 then raise exception 'bad steps'; end if;
  delete from funnel_counts where day < current_date - 400;
  foreach s in array p_names loop
    if s is null or s not in ('signin:shown', 'signin:started', 'signin:submitted', 'signin:done',
                             'auth:seen', 'auth:create', 'auth:typed', 'auth:sent', 'auth:made', 'auth:guest', 'auth:guest-made', 'auth:signin', 'auth:signed-in') then raise exception 'bad step'; end if;
    insert into funnel_counts as f (day, name, count) values (report_day(), s, 1)
    on conflict (day, name) do update set count = f.count + 1 where f.count < 1000000;
  end loop;
end $$;


-- ---------------------------------------------------- reading it: the owner
-- The records above can be read by no one with the public key. The person who
-- runs Cadence reads them as totals through insights(), which the Insights
-- page in the app calls (src/panel/views/insights.js). It answers only for an
-- account listed in owners, and only with counts, medians and names made of
-- code characters, never a row of one browser's activity. To add yourself,
-- sign in to Cadence with your email once, then in the SQL editor:
--
--   insert into owners select id from auth.users where email = 'you@example.com';
--
-- The table is granted to nobody and has no policy, so it can be changed only
-- there.

create table if not exists owners (
  user_id uuid primary key references auth.users on delete cascade
);
alter table owners enable row level security;

create or replace function insights(p_days integer default 30) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  d integer := least(greatest(coalesce(p_days, 30), 1), 180);
  tz constant text := 'America/Los_Angeles';
  today date := report_day();
  first_day date;
  since timestamptz;
begin
  if auth.uid() is null or not exists (select 1 from owners where user_id = auth.uid()) then
    raise exception 'not allowed';
  end if;
  -- The last d calendar days in Pacific time, today included, for every
  -- section: the counts by their day, the records by when they arrived.
  first_day := today - (d - 1);
  since := first_day::timestamp at time zone tz;

  return jsonb_build_object(
    'days', d,
    'today', today,
    'first_day', first_day,
    'time_zone', tz,
    -- Counts were dated by the UTC day (which starts at 4pm Pacific) until this date.
    'pacific_from', '2026-12-13',

    -- People with an account, from the sign-in service itself: not the
    -- installs below, which are anonymous and carry no account. Registered: an
    -- email confirmed or the 13-or-older step recorded. Unfinished: an email
    -- typed whose code was never entered, or a first Google sign-in that never
    -- confirmed. Guests: anonymous accounts holding a week. Hidden: anonymous
    -- accounts with no week (the assistant's, for someone with only a name).
    'accounts', (select to_jsonb(q) from (
      with a as (
        select u.id, u.created_at, coalesce(u.is_anonymous, false) as anon,
          not coalesce(u.is_anonymous, false) and (u.email_confirmed_at is not null or exists (select 1 from registrations r where r.user_id = u.id)) as registered,
          exists (select 1 from auth.identities i where i.user_id = u.id and i.provider = 'google') as google,
          exists (select 1 from planner_state p where p.user_id = u.id) as has_plan
        from auth.users u)
      select count(*) filter (where registered)::integer as registered,
        count(*) filter (where registered and created_at >= since)::integer as registered_in_range,
        count(*) filter (where registered and has_plan)::integer as registered_with_plan,
        count(*) filter (where registered and google)::integer as with_google,
        (select count(*) from registrations r where r.from_guest and r.confirmed_at >= since)::integer as from_guest_in_range,
        count(*) filter (where not anon and not registered)::integer as unfinished,
        count(*) filter (where anon and has_plan)::integer as guests,
        count(*) filter (where anon and has_plan and created_at >= since)::integer as guests_in_range,
        count(*) filter (where anon and not has_plan)::integer as hidden
      from a) q),

    -- Installs: browsers with usage data on (an ID each). Active: an "active"
    -- count for that reporting day. Turned off, or signed out of, an install
    -- and its rows are gone, so it is in none of these.
    'installs', (select to_jsonb(q) from (
      select count(distinct install_id)::integer as ever,
        count(distinct install_id) filter (where day = today)::integer as today,
        count(distinct install_id) filter (where day >= today - 6)::integer as days_7,
        count(distinct install_id) filter (where day >= today - 29)::integer as days_30,
        count(distinct install_id) filter (where day >= first_day)::integer as in_range
      from usage_events where event = 'active') q),

    -- Each day: installs active, and visits started (a visit counts once, on the day it started).
    'daily', (select coalesce(jsonb_agg(to_jsonb(q) order by q.day), '[]'::jsonb) from (
      with v as (select report_day(at) as day, count(distinct (install_id, session_id))::integer as visits
                 from ux_events where kind = 'session' and name = 'start' and at >= since group by 1)
      select g.day::date as day,
        (select count(distinct u.install_id) from usage_events u where u.event = 'active' and u.day = g.day::date)::integer as active,
        coalesce((select v.visits from v where v.day = g.day::date), 0) as visits
      from generate_series(first_day, today, interval '1 day') g(day)) q),

    -- Of the installs whose day N is over, how many were active exactly N days
    -- after their first active day. Too new: day N is today or later.
    'retention', (select coalesce(jsonb_agg(to_jsonb(q) order by q.after_days), '[]'::jsonb) from (
      with first_seen as (select install_id, min(day) as d0 from usage_events where event = 'active' group by install_id)
      select n.after_days,
        count(*) filter (where f.d0 + n.after_days < today)::integer as installs,
        count(*) filter (where f.d0 + n.after_days < today and exists (
          select 1 from usage_events a where a.install_id = f.install_id and a.event = 'active' and a.day = f.d0 + n.after_days))::integer as came_back,
        count(*) filter (where f.d0 + n.after_days >= today)::integer as too_new
      from first_seen f cross join (values (1), (7), (30)) n(after_days)
      group by n.after_days) q),

    -- The way in: browsers, each counted at most once per step in 30 days.
    'signup', (select coalesce(jsonb_agg(to_jsonb(q) order by q.step_order), '[]'::jsonb) from (
      select name, sum(count)::integer as browsers,
        array_position(array['auth:seen', 'auth:create', 'auth:typed', 'auth:sent', 'auth:made', 'auth:guest', 'auth:guest-made', 'auth:signin', 'auth:signed-in'], name) as step_order
      from funnel_counts where day >= first_day and name like 'auth:%' group by name) q),
    -- The older sign-up screen's counts: page loads, not people, with sign-ins mixed in.
    'signup_before', (select coalesce(jsonb_agg(to_jsonb(q) order by q.step_order), '[]'::jsonb) from (
      select name, sum(count)::integer as times,
        array_position(array['signin:shown', 'signin:started', 'signin:submitted', 'signin:done'], name) as step_order
      from funnel_counts where day >= first_day and name like 'signin:%' group by name) q),

    -- Setup. Finished here: the setup screens were gone through in this
    -- install. Arrived set up: the week was set up elsewhere (signing in on a
    -- second browser), said so by newer copies, and for older records a
    -- finished-setup count with no setup here.
    'setup', (select to_jsonb(q) from (
      with s as (select install_id, bool_or(name = 'setup:start') as started, bool_or(name = 'setup:done') as finished, bool_or(name = 'setup:arrived') as arrived
                 from ux_events where kind = 'step' and name like 'setup:%' and at >= since group by install_id),
           m as (select distinct install_id from ux_events where kind = 'milestone' and name = 'onboarded' and at >= since)
      select (select count(*) from s where started)::integer as started,
        (select count(*) from s where finished)::integer as finished_here,
        ((select count(*) from s where arrived and not finished) + (select count(*) from m where m.install_id not in (select install_id from s)))::integer as arrived,
        (select round(percentile_cont(0.5) within group (order by value)::numeric, 0) from ux_events where kind = 'step' and name = 'setup:done' and at >= since) as median_seconds,
        (select round(percentile_cont(0.9) within group (order by value)::numeric, 0) from ux_events where kind = 'step' and name = 'setup:done' and at >= since) as p90_seconds
      ) q),
    'setup_steps', (select coalesce(jsonb_agg(to_jsonb(q) order by q.installs desc, q.name), '[]'::jsonb) from (
      select name, count(distinct install_id)::integer as installs
      from ux_events where kind = 'step' and name like 'setup:%' and at >= since group by name) q),

    'tour', (select to_jsonb(q) from (
      select count(distinct install_id) filter (where name = 'tour:shown')::integer as shown,
        count(distinct install_id) filter (where name = 'tour:done')::integer as finished,
        count(distinct install_id) filter (where name = 'tour:skip')::integer as skipped
      from ux_events where kind = 'step' and name like 'tour:%' and at >= since) q),

    'tour_skips', (select coalesce(jsonb_agg(to_jsonb(q) order by q.stop), '[]'::jsonb) from (
      select (value + 1)::integer as stop, count(*)::integer as times
      from ux_events where kind = 'step' and name = 'tour:skip' and value is not null and at >= since group by value) q),

    -- Screen stays: one continuous period on a screen while the page shows.
    'screens', (select coalesce(jsonb_agg(to_jsonb(q) order by q.total_minutes desc), '[]'::jsonb) from (
      select name as screen,
        round(sum(value) / 60000.0, 1) as total_minutes,
        count(*)::integer as stays,
        round((percentile_cont(0.5) within group (order by value) / 1000.0)::numeric, 0) as median_stay_seconds,
        count(distinct install_id)::integer as installs
      from ux_events where kind = 'screen' and value is not null and at >= since group by name order by sum(value) desc limit 20) q),

    'most_pressed', (select coalesce(jsonb_agg(to_jsonb(q) order by q.presses desc, q.control), '[]'::jsonb) from (
      select name as control, count(*)::integer as presses, count(distinct install_id)::integer as installs
      from ux_events where kind = 'click' and at >= since group by name order by count(*) desc, name limit 15) q),

    'least_pressed', (select coalesce(jsonb_agg(to_jsonb(q) order by q.presses, q.control), '[]'::jsonb) from (
      select name as control, count(*)::integer as presses, count(distinct install_id)::integer as installs
      from ux_events where kind = 'click' and at >= since group by name order by count(*), name limit 10) q),

    'dead_clicks', (select coalesce(jsonb_agg(to_jsonb(q) order by q.presses desc, q.pressed_on), '[]'::jsonb) from (
      select coalesce(screen, 'none') as screen, name as pressed_on, count(*)::integer as presses, count(distinct install_id)::integer as installs
      from ux_events where kind = 'dead_click' and at >= since group by screen, name order by count(*) desc, name limit 10) q),

    'rage_clicks', (select coalesce(jsonb_agg(to_jsonb(q) order by q.bursts desc, q.control), '[]'::jsonb) from (
      select coalesce(screen, 'none') as screen, name as control, count(*)::integer as bursts, count(distinct install_id)::integer as installs
      from ux_events where kind = 'rage_click' and at >= since group by screen, name order by count(*) desc, name limit 10) q),

    'errors', (select coalesce(jsonb_agg(to_jsonb(q) order by q.times desc, q.error), '[]'::jsonb) from (
      with first_seen as (select install_id, min(at) as t0 from ux_events group by install_id)
      select e.name as error, count(*)::integer as times,
        count(*) filter (where e.at < f.t0 + interval '5 minutes')::integer as in_first_5_minutes,
        count(distinct e.install_id)::integer as installs
      from ux_events e join first_seen f using (install_id)
      where e.kind = 'error' and e.at >= since group by e.name order by count(*) desc, e.name limit 10) q),

    'early_errors', (select to_jsonb(q) from (
      with first_seen as (select install_id, min(at) as t0 from ux_events group by install_id having min(at) >= since)
      select count(*)::integer as new_installs,
        count(*) filter (where exists (select 1 from ux_events e where e.install_id = f.install_id and e.kind = 'error' and e.at < f.t0 + interval '5 minutes'))::integer as with_error
      from first_seen f) q),

    'speed', (select coalesce(jsonb_agg(to_jsonb(q) order by q.times desc, q.what), '[]'::jsonb) from (
      select name as what, count(*)::integer as times,
        round(percentile_cont(0.5) within group (order by value)::numeric, 0) as median_ms,
        round(percentile_cont(0.9) within group (order by value)::numeric, 0) as p90_ms
      from ux_events where kind = 'timing' and value is not null and at >= since group by name order by count(*) desc, name limit 15) q),

    -- Time to a first win, for installs that went through setup here only:
    -- one that arrived with a week set up elsewhere did not earn its wins here.
    'value', (select coalesce(jsonb_agg(to_jsonb(q) order by q.installs desc, q.milestone), '[]'::jsonb) from (
      select name as milestone, count(*)::integer as installs,
        round((percentile_cont(0.5) within group (order by value) / 60.0)::numeric, 1) as median_minutes
      from ux_events e where kind = 'milestone' and value is not null and at >= since
        and exists (select 1 from ux_events s where s.install_id = e.install_id and s.kind = 'step' and s.name = 'setup:start')
      group by name) q),

    -- Visits that started in the range. Length: the largest "so far" a visit
    -- sent, or, for one that sent none, its screen stays added up; unknown if neither.
    'visits', (select to_jsonb(q) from (
      with v as (
        select install_id, session_id,
          min(at) filter (where kind = 'session' and name = 'start') as started,
          coalesce(max(value) filter (where kind = 'session' and name = 'end'), sum(value) filter (where kind = 'screen')) as length_ms
        from ux_events where at >= since group by install_id, session_id)
      select count(*) filter (where started is not null)::integer as visits,
        count(distinct install_id) filter (where started is not null)::integer as installs,
        count(*) filter (where started is not null and report_day(started) = today)::integer as today,
        count(*) filter (where started is not null and length_ms is not null)::integer as known_length,
        round((percentile_cont(0.5) within group (order by length_ms) filter (where started is not null) / 60000.0)::numeric, 1) as median_minutes
      from v) q),

    'stops', (select coalesce(jsonb_agg(to_jsonb(q) order by q.installs desc, q.last_screen), '[]'::jsonb) from (
      with last_seen as (
        select distinct on (install_id) install_id, screen, kind, name, at
        from ux_events order by install_id, at desc, seq desc)
      select coalesce(screen, 'none') as last_screen, kind || ':' || name as last_thing, count(*)::integer as installs
      from last_seen where at < now() - interval '7 days' and at >= now() - interval '90 days'
      group by 1, 2 order by count(*) desc, 1 limit 10) q)
  );
end $$;


-- --------------------------------------------------------- delete my account
-- Removes the sign-in itself; every table above references auth.users or
-- profiles with "on delete cascade", so the plan, check-ins, kudos, nudges and
-- memberships go with it, and the wrong club codes counted for it
-- (join_attempts) are removed too. What is deliberately kept is the
-- assistant's count for the day (agent_usage, its totals and tickets): an id
-- and a number, removed soon after, so that deleting the account and signing
-- up again does not reset it.
--
-- A club the person leads first passes to the member who joined it earliest;
-- a class (whose leader is the teacher) is removed, as is a club with no one
-- else in it. That is done as the profile goes, so it happens however the
-- account is removed: here, or in the dashboard or Supabase's admin tools,
-- which do not call this function.

create or replace function hand_over_clubs() returns trigger
language plpgsql security definer set search_path = public as $$
declare led record; heir uuid;
begin
  for led in select id, kind from clubs where leader = old.id loop
    heir := null;
    if led.kind = 'club' then
      select user_id into heir from club_members
      where club_id = led.id and user_id <> old.id order by joined_at, user_id limit 1;
    end if;
    if heir is null then
      delete from clubs where id = led.id;
    else
      update clubs set leader = heir where id = led.id;
      update club_members set role = 'leader' where club_id = led.id and user_id = heir;
    end if;
  end loop;
  delete from join_attempts where user_id = old.id;
  return old;
end $$;

drop trigger if exists profiles_hand_over on profiles;
create trigger profiles_hand_over before delete on profiles
  for each row execute function hand_over_clubs();

-- It deletes only when asked with the word DELETE, which only the deletion
-- screen sends (views/manage.js), and, for an account, only within ten
-- minutes of signing in: the token's "amr" says when its owner last showed
-- who they are (a password, a code, Google), and renewing a session does not
-- move it. A guest has nothing to sign in with again, so only the word is
-- asked. Being one statement, it happens completely or not at all.
drop function if exists delete_my_account();
create or replace function delete_my_account(confirmation text default null) returns void
language plpgsql security definer set search_path = public as $$
declare guest boolean; latest bigint;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if confirmation is distinct from 'DELETE' then
    raise exception 'Deleting an account now has to be confirmed by typing DELETE. Reload Cadence, or update the extension, and try again.';
  end if;
  select coalesce(u.is_anonymous, false) into guest from auth.users u where u.id = auth.uid();
  if not found then return; end if;              -- already gone: the answer was lost the first time
  if not guest then
    select max((e ->> 'timestamp')::bigint) into latest
    from jsonb_array_elements(case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) e
    where jsonb_typeof(e) = 'object' and coalesce(e ->> 'timestamp', '') ~ '^[0-9]{1,12}$';
    if latest is null or latest < extract(epoch from now()) - 600 then
      raise exception 'Sign in again to delete your account. It has to be within ten minutes of signing in.';
    end if;
  end if;
  -- Also here for an account with no profile, which the trigger never sees.
  delete from join_attempts where user_id = auth.uid();
  delete from auth.users where id = auth.uid();
end $$;

-- ------------------------------------------------------------------- grants
-- What the app's API may reach, by name. Row level security above then
-- decides which rows. Each table gets exactly the actions its policies allow,
-- and no more. Run after everything else so every object exists.

grant usage on schema public to anon, authenticated;

-- Start from nothing, whatever this project granted by default when the
-- tables were made (many projects grant every new table to everyone and
-- leave the rest to the policies). Nothing at all is for someone not signed in.
revoke all on profiles, partnerships, invites, clubs, club_members, checkins, kudos, nudges, club_posts,
  planner_state, registrations, agent_usage, agent_usage_total, agent_usage_tickets, join_attempts, visit_counts, usage_events, ux_events, ux_quota, funnel_counts, owners, partner_overview from anon, authenticated;

-- Signed in: the tables the app reads and writes, and only in the ways it does.
grant select, insert, update on profiles to authenticated;
grant select, delete on partnerships to authenticated;
grant select on invites to authenticated;
grant insert (code) on invites to authenticated;                      -- owner and time are filled in by the database
grant select on clubs to authenticated;
grant update (name, commitment) on clubs to authenticated;          -- a leader renames a club; its code and leader are not editable
grant select, delete on club_members to authenticated;
grant select, delete on checkins to authenticated;
grant insert (title, kind, color, club_id, minutes, feel, note, at) on checkins to authenticated;
grant select, delete on kudos to authenticated;
grant insert (checkin_id) on kudos to authenticated;
grant select on nudges to authenticated;
grant insert (to_user, message) on nudges to authenticated;          -- sender and time are filled in by the database
grant update (seen) on nudges to authenticated;                     -- a nudge can be marked read, not rewritten
grant delete on nudges to authenticated;                            -- its recipient can clear it
grant select on club_posts to authenticated;
grant insert (club_id, text) on club_posts to authenticated;
grant delete on club_posts to authenticated;                         -- only your own ("delete own club posts")
grant select, insert, update, delete on planner_state to authenticated;
grant select on registrations to authenticated;                      -- written only by complete_registration()
grant select on partner_overview to authenticated;

-- agent_usage (and its totals and tickets), join_attempts, visit_counts and
-- the usage tables (usage_events, ux_events, ux_quota, funnel_counts) and
-- owners are granted to nobody. They are reached only
-- through their functions, which run with the database owner's rights, and
-- read by the project's owner in the dashboard.

-- Functions. A new function can be run by anyone until that is taken away,
-- so it is taken away from everyone first and then given to who needs it.
revoke execute on function
  my_club_ids(), is_connected(uuid), may_nudge(uuid), accept_invite(text), create_club(text, text, jsonb), join_club(text), rotate_club_code(uuid), leave_club(uuid),
  club_members_progress(uuid, timestamptz), my_club_overview(timestamptz),
  bump_agent_usage(boolean), refund_agent_usage(uuid), delete_my_account(text), count_visit(text, text, text), record_usage(uuid, text, date), forget_usage(uuid), record_events(uuid, uuid, jsonb), count_steps(text[]), insights(integer), handle_new_user(), club_sessions(jsonb), report_day(timestamptz),
  limit_per_day(), anonymous_account(), hand_over_clubs(), registered_account(), complete_registration(text, boolean), tidy_accounts(), guest_plan_limits()
  from public, anon, authenticated;

grant execute on function
  my_club_ids(), is_connected(uuid), may_nudge(uuid), accept_invite(text), create_club(text, text, jsonb), join_club(text), rotate_club_code(uuid), leave_club(uuid),
  club_members_progress(uuid, timestamptz), my_club_overview(timestamptz),
  bump_agent_usage(boolean), refund_agent_usage(uuid), delete_my_account(text), anonymous_account(), registered_account(), complete_registration(text, boolean), insights(integer)
  to authenticated;

-- The visit counter and the usage counts are the only things a visitor without
-- an account can call.
grant execute on function count_visit(text, text, text) to anon, authenticated;
grant execute on function record_usage(uuid, text, date), forget_usage(uuid) to anon, authenticated;
grant execute on function record_events(uuid, uuid, jsonb), count_steps(text[]) to anon, authenticated;

-- ------------------------------------------------------------ email forwarding
-- A student can give Cadence an address of their own (<12 letters>@cadencestudy.com)
-- and have their email account forward mail to it. Cloudflare receives the
-- mail (cloudflare/email-worker.js) and hands it to netlify/functions/
-- inbound-mail.mjs, which finds dates, times and event words in it
-- (lib/forwarded.js, the same rules the extension uses) and saves only the
-- events, here. The email itself is never saved anywhere.
--   mail_inboxes        one per student who turned forwarding on: the
--                       address, their time zone (so "tomorrow" is their
--                       tomorrow), when mail last came, a daily count, and
--                       the code their email provider sends to confirm the
--                       address, kept for two days so the app can show it.
--   forwarded_events    what was found: the event as the calendar draws it,
--                       with the sentence it came from, the sender's name and
--                       address and the subject. Deleted two days after the
--                       event ends, and when forwarding is turned off.
--   mail_delivery_key   a hash of the secret the mail service sends with each
--                       email. Only the database owner can set it.
create table if not exists mail_inboxes (
  user_id uuid primary key references auth.users(id) on delete cascade,
  token text not null unique check (token ~ '^[0-9a-f]{12}$'),
  tz text not null default 'America/Los_Angeles' check (tz ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$' and length(tz) <= 64),
  created_at timestamptz not null default now(),
  last_mail_at timestamptz,
  mails_day date,
  mails_today integer not null default 0,
  confirm_code text,
  confirm_at timestamptz
);
alter table mail_inboxes enable row level security;
-- The confirmation is a code, or Google's own link to press (school accounts).
alter table mail_inboxes drop constraint if exists mail_inboxes_confirm_code_check;
alter table mail_inboxes add constraint mail_inboxes_confirm_code_check
  check (confirm_code ~ '^([0-9]{4,12}|https://mail(-settings)?[.]google[.]com/mail/[^ "<>]+)$' and length(confirm_code) <= 900);
drop policy if exists "read own mail inbox" on mail_inboxes;
create policy "read own mail inbox" on mail_inboxes for select using (user_id = (select auth.uid()));

create table if not exists forwarded_events (
  user_id uuid not null references auth.users(id) on delete cascade,
  id text not null check (id ~ '^mail_fw[0-9a-f]{24}_[0-9]{1,2}$'),
  event jsonb not null,
  ends_at timestamptz not null,
  hidden boolean not null default false,
  arrived_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table forwarded_events enable row level security;
drop policy if exists "read own forwarded events" on forwarded_events;
create policy "read own forwarded events" on forwarded_events for select using (user_id = (select auth.uid()));
drop policy if exists "delete own forwarded events" on forwarded_events;
create policy "delete own forwarded events" on forwarded_events for delete using (user_id = (select auth.uid()));
-- Guests and the hidden account never have an address (start_mail_forwarding), and these say so again.
drop policy if exists "not for anonymous accounts" on mail_inboxes;
create policy "not for anonymous accounts" on mail_inboxes as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));
drop policy if exists "not for anonymous accounts" on forwarded_events;
create policy "not for anonymous accounts" on forwarded_events as restrictive to authenticated
  using ((select registered_account())) with check ((select registered_account()));

create table if not exists mail_delivery_key (
  id boolean primary key default true check (id),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$')
);
alter table mail_delivery_key enable row level security;

revoke all on mail_inboxes, forwarded_events, mail_delivery_key from anon, authenticated;
grant select on mail_inboxes to authenticated;
grant select, delete on forwarded_events to authenticated;

/** The project owner sets the mail service's secret, once, in the SQL editor:
    select set_mail_delivery_key('the same secret as in Cloudflare'); */
create or replace function set_mail_delivery_key(p_key text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if length(coalesce(p_key, '')) < 32 then raise exception 'Use a secret of at least 32 characters'; end if;
  insert into mail_delivery_key (id, key_hash) values (true, encode(sha256(convert_to(p_key, 'UTF8')), 'hex'))
    on conflict (id) do update set key_hash = excluded.key_hash;
end $$;

/** Is this the mail service's secret? */
create or replace function mail_key_ok(p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from mail_delivery_key k
    where k.key_hash = encode(sha256(convert_to(coalesce(p_key, ''), 'UTF8')), 'hex'))
$$;

/** Turn forwarding on (or see it): the student's address, made the first time,
    and what has come to it. Only an account with an email, not a guest. */
create or replace function start_mail_forwarding(p_tz text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r mail_inboxes;
begin
  if not registered_account() then raise exception 'Make an account to forward email to Cadence'; end if;
  insert into mail_inboxes (user_id, token, tz)
    values (auth.uid(), substr(replace(gen_random_uuid()::text, '-', ''), 1, 12),
            case when p_tz ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}$' and length(p_tz) <= 64 then p_tz else 'America/Los_Angeles' end)
    on conflict (user_id) do update set tz = excluded.tz
    returning * into r;
  return jsonb_build_object('token', r.token, 'confirm_code', case when r.confirm_at > now() - interval '2 days' then r.confirm_code end,
    'confirm_at', r.confirm_at, 'last_mail_at', r.last_mail_at);
end $$;

/** Turn forwarding off: the address and everything found through it are deleted. */
create or replace function stop_mail_forwarding() returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from forwarded_events where user_id = auth.uid();
  delete from mail_inboxes where user_id = auth.uid();
end $$;

/** Hide an event found in forwarded mail, or show it again (Undo). */
create or replace function hide_forwarded_event(p_id text, p_hidden boolean) returns boolean
language sql security definer set search_path = public as $$
  with x as (update forwarded_events set hidden = coalesce(p_hidden, true)
    where user_id = auth.uid() and id = p_id returning 1)
  select exists (select 1 from x)
$$;

/** For the mail service: the time zone of the student an address belongs to,
    or null when there is no such address. Refuses without the secret, and
    past 100 emails in a day. */
create or replace function forwarding_inbox(p_key text, p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare r mail_inboxes;
begin
  if not mail_key_ok(p_key) then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into r from mail_inboxes where token = lower(coalesce(p_token, ''));
  if not found then return null; end if;
  return jsonb_build_object('tz', r.tz, 'full', r.mails_day = current_date and r.mails_today >= 100);
end $$;

/** For the mail service: what one email to an address held. Counts it,
    keeps the confirmation code if it was one, and saves up to five events. */
create or replace function deliver_forwarded_mail(p_key text, p_token text, p_events jsonb, p_confirm text) returns integer
language plpgsql security definer set search_path = public as $$
declare r mail_inboxes; e jsonb; n integer := 0;
begin
  if not mail_key_ok(p_key) then raise exception 'not allowed' using errcode = '42501'; end if;
  update mail_inboxes set
      last_mail_at = now(),
      mails_today = case when mails_day = current_date then mails_today + 1 else 1 end,
      mails_day = current_date,
      confirm_code = case when p_confirm ~ '^([0-9]{4,12}|https://mail(-settings)?[.]google[.]com/mail/[^ "<>]+)$' and length(p_confirm) <= 900 then p_confirm
                          when confirm_at < now() - interval '2 days' then null else confirm_code end,
      confirm_at = case when p_confirm ~ '^([0-9]{4,12}|https://mail(-settings)?[.]google[.]com/mail/[^ "<>]+)$' and length(p_confirm) <= 900 then now() else confirm_at end
    where token = lower(coalesce(p_token, ''))
    returning * into r;
  if not found then return 0; end if;
  if jsonb_typeof(p_events) = 'array' then
    for e in select value from jsonb_array_elements(p_events) limit 5 loop
      if (e ->> 'id') ~ '^mail_fw[0-9a-f]{24}_[0-9]{1,2}$' and (e ->> 'end') is not null and octet_length(e::text) <= 4000 then
        insert into forwarded_events (user_id, id, event, ends_at)
          values (r.user_id, e ->> 'id', e, (e ->> 'end')::timestamptz)
          on conflict (user_id, id) do nothing;
        n := n + 1;
      end if;
    end loop;
  end if;
  delete from forwarded_events where user_id = r.user_id and ends_at < now() - interval '2 days';
  delete from forwarded_events where user_id = r.user_id and id in (
    select id from forwarded_events where user_id = r.user_id order by arrived_at desc offset 300);
  return n;
end $$;

revoke execute on function set_mail_delivery_key(text), mail_key_ok(text), start_mail_forwarding(text), stop_mail_forwarding(),
  hide_forwarded_event(text, boolean), forwarding_inbox(text, text), deliver_forwarded_mail(text, text, jsonb, text)
  from public, anon, authenticated;
grant execute on function start_mail_forwarding(text), stop_mail_forwarding(), hide_forwarded_event(text, boolean) to authenticated;
grant execute on function forwarding_inbox(text, text), deliver_forwarded_mail(text, text, jsonb, text) to anon, authenticated;

-- Tell the API to look again, so the grants and functions above are in
-- effect straight away.
notify pgrst, 'reload schema';
