-- Checks email forwarding in supabase/schema.sql against a real database,
-- without keeping anything: it ends by raising an error on purpose, which
-- undoes it all (the mail key it sets included). Run it after schema.sql, in
-- Supabase > SQL editor.
--
--   Success:  ERROR: ROLLED BACK: every forwarding check passed
--   Failure:  ERROR: FAIL ... (the message says which check)

do $t$
declare
  a uuid := 'b0000000-0000-4000-8000-00000000000a';   -- an account with an email
  b uuid := 'b0000000-0000-4000-8000-00000000000b';   -- another account
  g uuid := 'b0000000-0000-4000-8000-00000000000c';   -- a guest
  key text := 'zz-check-' || md5(random()::text) || md5(random()::text);
  had text; tok_a text; tok_b text; r jsonb; n int;
  ev jsonb;
begin
  select key_hash into had from mail_delivery_key;
  insert into auth.users (id, aud, role, email, is_anonymous, email_confirmed_at, created_at, raw_app_meta_data) values
    (a, 'authenticated', 'authenticated', 'zz-fwd-a@example.invalid', false, now(), now(), '{"provider": "email", "providers": ["email"]}'),
    (b, 'authenticated', 'authenticated', 'zz-fwd-b@example.invalid', false, now(), now(), '{"provider": "email", "providers": ["email"]}'),
    (g, 'authenticated', 'authenticated', null, true, null, now(), '{"provider": "anonymous", "providers": []}');
  perform set_mail_delivery_key(key);

  -- 1. A guest gets no address.
  perform set_config('request.jwt.claims', json_build_object('sub', g, 'role', 'authenticated', 'is_anonymous', true, 'app_metadata', json_build_object('providers', '[]'::json))::text, true);
  set local role authenticated;
  begin perform start_mail_forwarding('America/Los_Angeles'); raise exception 'FAIL a guest got a Cadence address';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  reset role;

  -- 2. Two accounts get addresses of their own.
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated', 'is_anonymous', false, 'app_metadata', json_build_object('providers', json_build_array('email')))::text, true);
  set local role authenticated;
  tok_b := start_mail_forwarding('America/New_York') ->> 'token';
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'app_metadata', json_build_object('providers', json_build_array('email')))::text, true);
  set local role authenticated;
  tok_a := start_mail_forwarding('America/Los_Angeles') ->> 'token';
  if tok_a !~ '^[0-9a-f]{12}$' or tok_a = tok_b then raise exception 'FAIL the addresses are % and %', tok_a, tok_b; end if;
  if (start_mail_forwarding('America/Los_Angeles') ->> 'token') <> tok_a then raise exception 'FAIL turning it on again changed the address'; end if;
  begin insert into mail_inboxes (user_id, token) values (a, 'aaaaaaaaaaaa'); raise exception 'FAIL a student wrote an address row';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin insert into forwarded_events (user_id, id, event, ends_at) values (a, 'mail_fw000000000000000000000000_0', '{}', now()); raise exception 'FAIL a student wrote an event directly';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform 1 from mail_delivery_key; raise exception 'FAIL a student can read the mail key';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  reset role;

  -- 3. The mail service: nothing without the key; with it, events are saved for the right student.
  set local role anon;
  begin perform forwarding_inbox('wrong', tok_a); raise exception 'FAIL the inbox answered without the key';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  begin perform deliver_forwarded_mail('wrong', tok_a, '[]', null); raise exception 'FAIL a delivery went in without the key';
  exception when others then if sqlerrm like 'FAIL%' then raise; end if; end;
  r := forwarding_inbox(key, tok_a);
  if r ->> 'tz' <> 'America/Los_Angeles' or (r ->> 'full')::boolean then raise exception 'FAIL the inbox answered %', r; end if;
  if forwarding_inbox(key, 'ffffffffffff') is not null then raise exception 'FAIL an unknown address was found'; end if;
  ev := jsonb_build_object('id', 'mail_fw0123456789abcdef01234567_0', 'title', 'Practice', 'start', now() + interval '1 day', 'end', now() + interval '1 day 1 hour', 'source', 'mail');
  n := deliver_forwarded_mail(key, tok_a, jsonb_build_array(ev, ev || '{"id": "bad id"}', ev || jsonb_build_object('id', 'mail_fw0123456789abcdef01234567_1', 'end', now() - interval '3 days')), null);
  if n <> 2 then raise exception 'FAIL % events were taken, not 2', n; end if;
  perform deliver_forwarded_mail(key, tok_a, '[]', 'https://mail-settings.google.com/mail/vf-%5Babc%5D-1234567890');
  perform deliver_forwarded_mail(key, tok_a, '[]', 'https://evil.test/mail/vf-1234567890');
  reset role;
  if (select confirm_code from mail_inboxes where user_id = a) is distinct from 'https://mail-settings.google.com/mail/vf-%5Babc%5D-1234567890' then
    raise exception 'FAIL the confirm link was not kept, or another link replaced it'; end if;
  set local role anon;
  perform deliver_forwarded_mail(key, tok_a, '[]', '123456789');
  reset role;
  select count(*) into n from forwarded_events where user_id = a;
  if n <> 1 then raise exception 'FAIL % events kept, not the 1 that has not ended', n; end if;

  -- 4. Each student sees only their own, can hide and delete theirs, and sees the code.
  set local role authenticated;
  select count(*) into n from forwarded_events;
  if n <> 1 then raise exception 'FAIL a sees % events', n; end if;
  r := start_mail_forwarding('America/Los_Angeles');
  if r ->> 'confirm_code' <> '123456789' then raise exception 'FAIL the code is %', r ->> 'confirm_code'; end if;
  if not hide_forwarded_event('mail_fw0123456789abcdef01234567_0', true) then raise exception 'FAIL could not hide an event'; end if;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', b, 'role', 'authenticated', 'is_anonymous', false, 'app_metadata', json_build_object('providers', json_build_array('email')))::text, true);
  set local role authenticated;
  select count(*) into n from forwarded_events;
  if n <> 0 then raise exception 'FAIL b sees % of a''s events', n; end if;
  select count(*) into n from mail_inboxes;
  if n <> 1 then raise exception 'FAIL b sees % addresses', n; end if;
  if hide_forwarded_event('mail_fw0123456789abcdef01234567_0', false) then raise exception 'FAIL b changed a''s event'; end if;
  delete from forwarded_events where user_id = a;
  reset role;
  select count(*) into n from forwarded_events where user_id = a;
  if n <> 1 then raise exception 'FAIL b deleted a''s event'; end if;

  -- 5. The 101st email in a day is refused.
  update mail_inboxes set mails_day = current_date, mails_today = 100 where user_id = a;
  if not (forwarding_inbox(key, tok_a) ->> 'full')::boolean then raise exception 'FAIL the 101st email was not refused'; end if;

  -- 6. Turning it off deletes the address and the events; deleting the account deletes b's.
  perform set_config('request.jwt.claims', json_build_object('sub', a, 'role', 'authenticated', 'is_anonymous', false, 'app_metadata', json_build_object('providers', json_build_array('email')))::text, true);
  set local role authenticated;
  perform stop_mail_forwarding();
  reset role;
  if exists (select 1 from mail_inboxes where user_id = a) or exists (select 1 from forwarded_events where user_id = a) then raise exception 'FAIL Turn off left something'; end if;
  if forwarding_inbox(key, tok_a) is not null then raise exception 'FAIL the old address still works'; end if;
  delete from auth.users where id = b;
  if exists (select 1 from mail_inboxes where user_id = b) then raise exception 'FAIL deleting the account left its address'; end if;

  raise exception 'ROLLED BACK: every forwarding check passed';
end $t$;
