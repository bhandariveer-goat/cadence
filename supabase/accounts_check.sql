-- Checks the rules for accounts in supabase/schema.sql against a real
-- database, without keeping anything: it ends by raising an error on purpose,
-- which undoes it all. Run it after schema.sql, in Supabase > SQL editor.
--
--   Success:  ERROR: ROLLED BACK: every account check passed
--   Failure:  ERROR: FAIL ... (the message says which check)
--
-- Who is checked: a guest (anonymous), an account with an email, an account
-- Google made that has not confirmed 13 or older, and another guest whose
-- week must stay out of reach.

do $t$
declare
  g uuid := 'a0000000-0000-4000-8000-00000000000a';    -- a guest
  g2 uuid := 'a0000000-0000-4000-8000-00000000000b';   -- another guest
  r uuid := 'a0000000-0000-4000-8000-00000000000c';    -- an account with an email
  u uuid := 'a0000000-0000-4000-8000-00000000000d';    -- Google, not yet confirmed
  old uuid := 'a0000000-0000-4000-8000-00000000000e';  -- a guest nobody has used for a year
  kept uuid := 'a0000000-0000-4000-8000-00000000000f'; -- a guest made a year ago, renewed yesterday
  n int; ok boolean;
  club uuid; club_code text; post uuid;
  as_who text;
begin
  insert into auth.users (id, aud, role, email, is_anonymous, email_confirmed_at, created_at, raw_app_meta_data) values
    (g, 'authenticated', 'authenticated', null, true, null, now(), '{"provider": "anonymous", "providers": []}'),
    (g2, 'authenticated', 'authenticated', null, true, null, now(), '{"provider": "anonymous", "providers": []}'),
    (r, 'authenticated', 'authenticated', 'zz-check-r@example.invalid', false, now(), now(), '{"provider": "email", "providers": ["email"]}'),
    (u, 'authenticated', 'authenticated', 'zz-check-u@example.invalid', false, now(), now(), '{"provider": "google", "providers": ["google"]}'),
    (old, 'authenticated', 'authenticated', null, true, null, now(), '{"provider": "anonymous", "providers": []}'),
    (kept, 'authenticated', 'authenticated', null, true, null, now(), '{"provider": "anonymous", "providers": []}');
  -- Saving a guest's week tidies old guests now and then (guest_plan_limits),
  -- so the two old guests are made new and aged only once their weeks are in:
  -- a tidy during this setup cannot take one before the check is ready for it.
  insert into planner_state (user_id, data, updated_at) values
    (g2, '{"tasks": {}}', now()), (old, '{"tasks": {}}', now()), (kept, '{"tasks": {}}', now());
  update planner_state set updated_at = now() - interval '400 days' where user_id in (old, kept);
  update auth.users set created_at = now() - interval '400 days', last_sign_in_at = now() - interval '400 days' where id in (old, kept);
  insert into auth.sessions (id, user_id, created_at, updated_at, refreshed_at) values
    (gen_random_uuid(), kept, now() - interval '400 days', now() - interval '1 day', (now() - interval '1 day') at time zone 'UTC');

  -- 1. A guest keeps its own week, and nothing else.
  perform set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated', 'is_anonymous', true,
    'app_metadata', json_build_object('providers', '[]'::json), 'amr', json_build_array(json_build_object('method', 'anonymous', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  set local role authenticated;
  insert into planner_state (user_id, data, updated_at) values (g, '{"tasks": {}}', now());
  select count(*) into n from planner_state;
  if n <> 1 then raise exception 'FAIL a guest sees % weeks, not just its own', n; end if;
  begin insert into planner_state (user_id, data) values (g2, '{}'); raise exception 'FAIL a guest wrote another guest''s week';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin insert into checkins (title) values ('zz'); raise exception 'FAIL a guest could share a check-in';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform create_club('zz', 'club', null); raise exception 'FAIL a guest could start a club';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  select count(*) into n from profiles;
  if n <> 0 then raise exception 'FAIL a guest can read % profiles', n; end if;
  begin perform complete_registration('x', true); raise exception 'FAIL a guest recorded a registration';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin update planner_state set data = jsonb_build_object('big', repeat(md5(random()::text), 40000)) where user_id = g; raise exception 'FAIL a guest saved a week over the guest size';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  reset role;

  -- 2. Google, not yet confirmed: keeps nothing until it says it is 13 or older.
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated', 'is_anonymous', false,
    'app_metadata', json_build_object('providers', json_build_array('google')), 'amr', json_build_array(json_build_object('method', 'oauth', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  set local role authenticated;
  begin insert into planner_state (user_id, data, updated_at) values (u, '{}', now()); raise exception 'FAIL an unconfirmed Google account saved a week';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  perform complete_registration('2026-12-12', false);
  insert into planner_state (user_id, data, updated_at) values (u, '{}', now());
  select count(*) into n from registrations;
  if n <> 1 then raise exception 'FAIL the account sees % registrations, not its own', n; end if;
  reset role;

  -- 2b. What you posted, you can remove (California, Business and Professions
  -- Code 22581): a club update is deleted by whoever posted it, and by no one else.
  set local role authenticated;
  select (create_club('zz check club', 'club', null)).id into club;
  insert into club_posts (club_id, text) values (club, 'zz check update') returning id into post;
  reset role;
  select code into club_code from clubs where id = club;
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false,
    'app_metadata', json_build_object('providers', json_build_array('email')), 'amr', json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  set local role authenticated;
  perform join_club(club_code);
  select count(*) into n from club_posts where id = post;
  if n <> 1 then raise exception 'FAIL a member cannot see the club''s update'; end if;
  delete from club_posts where id = post;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL a member deleted the leader''s update'; end if;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated', 'is_anonymous', false,
    'app_metadata', json_build_object('providers', json_build_array('google')), 'amr', json_build_array(json_build_object('method', 'oauth', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  set local role authenticated;
  delete from club_posts where id = post;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL the leader could not delete their own update'; end if;
  reset role;

  -- 3. Deleting: the word, then a recent sign-in, for an account.
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false,
    'app_metadata', json_build_object('providers', json_build_array('email')), 'amr', json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch from now() - interval '2 hours')::bigint)))::text, true);
  set local role authenticated;
  begin perform delete_my_account(); raise exception 'FAIL deleted with no word';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform delete_my_account('delete'); raise exception 'FAIL deleted with the word in lower case';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform delete_my_account('DELETE'); raise exception 'FAIL deleted two hours after signing in';
  exception when others then if sqlerrm like 'FAIL%' or sqlerrm not like 'Sign in again%' then raise; end if; end;
  reset role;
  if not exists (select 1 from auth.users where id = r) then raise exception 'FAIL the account is gone after a refused delete'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', r, 'role', 'authenticated', 'is_anonymous', false,
    'app_metadata', json_build_object('providers', json_build_array('email')), 'amr', json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch from now())::bigint)))::text, true);
  set local role authenticated;
  perform delete_my_account('DELETE');
  reset role;
  if exists (select 1 from auth.users where id = r) or exists (select 1 from profiles where id = r) then raise exception 'FAIL a confirmed, recent delete left the account'; end if;
  -- A guest has nothing to sign in with again: the word is enough.
  perform set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated', 'is_anonymous', true, 'amr', '[]'::json)::text, true);
  set local role authenticated;
  perform delete_my_account('DELETE');
  reset role;
  if exists (select 1 from auth.users where id = g) or exists (select 1 from planner_state where user_id = g) then raise exception 'FAIL a guest''s delete left its week'; end if;
  if not exists (select 1 from planner_state where user_id = g2) then raise exception 'FAIL deleting one guest touched another'; end if;
  -- An old guest token for an account that now has an email does not skip the sign-in check.
  update auth.users set is_anonymous = false, email = 'zz-check-g2@example.invalid', email_confirmed_at = now() where id = g2;
  perform set_config('request.jwt.claims', json_build_object('sub', g2, 'role', 'authenticated', 'is_anonymous', true, 'amr', '[]'::json)::text, true);
  set local role authenticated;
  begin perform delete_my_account('DELETE'); raise exception 'FAIL a guest token deleted an account that has an email';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  reset role;

  -- 4. Tidying guests: by the last renewal or save, not by last_sign_in_at.
  perform set_config('request.jwt.claims', '', true);
  perform tidy_accounts();
  if exists (select 1 from auth.users where id = old) then raise exception 'FAIL a guest unused for a year was kept'; end if;
  if not exists (select 1 from auth.users where id = kept) then raise exception 'FAIL a guest renewed yesterday was removed'; end if;
  if not exists (select 1 from auth.users where id = u) then raise exception 'FAIL tidying removed an account that is not a guest'; end if;

  raise exception 'ROLLED BACK: every account check passed';
end $t$;
