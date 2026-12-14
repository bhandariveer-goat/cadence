// A stand-in for Supabase (sign-in and database), for tests of accounts in
// scripts/accounts_test.js. It answers fetch() inside the page, so a test can
// say exactly what goes wrong and when. Test-only, never shipped.
//
// The sign-in rules are the ones in Supabase's own server (supabase/auth
// v2.199.0, the version the project runs), and the database rules are the ones
// in supabase/schema.sql. What matters most here:
//
//   - an email added to an anonymous account keeps the account's id, and only
//     counts once the code is typed (verify, type "email_change");
//   - a token says what was true when it was made: one made while the account
//     was anonymous still says so after the account has an email;
//   - renewing a session does not change when the person signed in (amr).
//
// Ways to make it fail, for the next request whose address contains `match`:
//   fail(match, {offline: true})     never arrives
//   fail(match, {lost: true})        done, but the answer never comes back
//   fail(match, {status, code, msg}) refused
//   fail(match, {html: 403})         a page from something in the way, such as a school's web filter
//   hold(match)                      waits until release() is called

export const CODE = '123456';
const uuid = () => crypto.randomUUID();
const b64 = (s) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return b64(String.fromCharCode(...new Uint8Array(d)));
}

/** Makes one project, empty, and takes over window.fetch for its address. */
export function fakeSupabase(base) {
  const db = {
    users: new Map(),          // id -> {id, email, confirmed, anonymous, password, emailChange, google, providers}
    plans: new Map(),          // user id -> {data, updated_at}
    registered: new Map(),     // user id -> {policy, from_guest}
    names: new Map(),
    sessions: new Map(),       // access token -> claims as they were when it was made
    refresh: new Map(),        // refresh token -> {user, amr, used}
    mail: [],                  // {to, kind}
    codes: new Map(),          // PKCE: auth code -> {user, challenge, amr}
    calls: [],                 // "METHOD path" of every request
    minutes: 0                 // moves the clock the token times are checked against
  };
  const now = () => Math.floor(Date.now() / 1000) + db.minutes * 60;
  let plan = [];               // failures waiting to happen

  const json = (status, body) => new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const refuse = (status, code, msg) => json(status, { code: status, error_code: code, msg: msg || code });
  const shown = (u) => ({ id: u.id, email: u.email || '', is_anonymous: !!u.anonymous, app_metadata: { provider: u.providers[0], providers: [...u.providers] }, email_change: u.emailChange || undefined });

  function session(u, method, amr = null) {
    const token = `at_${uuid()}`, refresh = `rt_${uuid()}`;
    const times = amr || [{ method, timestamp: now() }];
    db.sessions.set(token, { sub: u.id, is_anonymous: !!u.anonymous, providers: [...u.providers], amr: times });
    db.refresh.set(refresh, { user: u.id, amr: times, used: false });
    return { access_token: token, refresh_token: refresh, expires_in: 3600, user: shown(u) };
  }
  const byEmail = (email) => [...db.users.values()].find((u) => u.email === String(email).toLowerCase());
  const make = (o) => { const u = { id: uuid(), email: '', confirmed: false, anonymous: false, password: null, emailChange: '', google: null, providers: [], ...o }; db.users.set(u.id, u); return u; };
  const claimsOf = (headers) => db.sessions.get(String(headers.authorization || '').replace(/^Bearer /, '')) || null;
  const registeredAccount = (c) => !!c && !c.is_anonymous && (db.registered.has(c.sub) || c.providers.includes('email'));

  // ---------------------------------------------------------------- sign-in
  async function auth(method, path, query, body, headers) {
    const claims = claimsOf(headers);
    const me = claims ? db.users.get(claims.sub) : null;
    const needUser = () => (!claims ? refuse(401, 'no_authorization', 'This endpoint requires a Bearer token') : !me ? refuse(403, 'user_not_found', 'User from sub claim in JWT does not exist') : null);

    if (path === 'signup' && !body.email) return json(200, session(make({ anonymous: true }), 'anonymous'));
    if (path === 'otp') {
      let u = byEmail(body.email);
      if (!u && body.create_user === false) return refuse(422, 'otp_disabled', 'Signups not allowed for otp');
      u ||= make({ email: String(body.email).toLowerCase(), providers: ['email'] });
      db.mail.push({ to: u.email, kind: u.confirmed ? 'code' : 'confirm' });
      u.code = CODE;
      return json(200, {});
    }
    if (path === 'verify') {
      const email = String(body.email || '').toLowerCase();
      if (body.type === 'email_change') {
        const u = [...db.users.values()].find((x) => x.emailChange === email);
        if (!u || body.token !== CODE) return refuse(403, 'otp_expired', 'Token has expired or is invalid');
        Object.assign(u, { email, emailChange: '', confirmed: true, anonymous: false });
        if (!u.providers.includes('email')) u.providers.push('email');
        return json(200, session(u, 'otp'));
      }
      const u = byEmail(email);
      if (!u || !u.code || body.token !== u.code) return refuse(403, 'otp_expired', 'Token has expired or is invalid');
      Object.assign(u, { confirmed: true, code: null });
      return json(200, session(u, 'otp'));
    }
    if (path === 'token') {
      const grant = query.get('grant_type');
      if (grant === 'password') {
        const u = byEmail(body.email);
        if (!u || !u.password || u.password !== body.password) return refuse(400, 'invalid_credentials', 'Invalid login credentials');
        return json(200, session(u, 'password'));
      }
      if (grant === 'refresh_token') {
        const r = db.refresh.get(body.refresh_token);
        const u = r && db.users.get(r.user);
        if (!r || r.used || !u) return refuse(400, r?.used ? 'refresh_token_already_used' : 'refresh_token_not_found', 'Invalid Refresh Token');
        r.used = true;
        return json(200, session(u, null, r.amr));
      }
      if (grant === 'pkce') {
        const c = db.codes.get(body.auth_code);
        if (!c) return refuse(404, 'flow_state_not_found', 'invalid flow state, no valid flow state found');
        if (await sha256(body.code_verifier) !== c.challenge) return refuse(400, 'bad_code_verifier', 'code challenge does not match');
        db.codes.delete(body.auth_code);
        return json(200, session(db.users.get(c.user), 'oauth'));
      }
    }
    if (path === 'logout') return json(204);
    if (path === 'user' && method === 'GET') return needUser() || json(200, shown(me));
    if (path === 'user' && method === 'PUT') {
      const bad = needUser();
      if (bad) return bad;
      if (me.anonymous && body.password && !body.email) return refuse(422, 'validation_failed', 'Updating password of an anonymous user without an email or phone is not allowed');
      if (body.email && body.email !== me.email) {
        const other = byEmail(body.email);
        if (other && other.id !== me.id) return refuse(422, 'email_exists', 'A user with this email address has already been registered');
        me.emailChange = String(body.email).toLowerCase();
        db.mail.push({ to: me.emailChange, kind: 'email_change' });
      }
      if (body.password) {
        if (body.password.length < 8) return refuse(422, 'weak_password', 'Password should be at least 8 characters.');
        if (me.password === body.password) return refuse(422, 'same_password', 'New password should be different from the old password.');
        me.password = body.password;
      }
      return json(200, shown(me));
    }
    if (path === 'user/identities/authorize') {
      const bad = needUser();
      if (bad) return bad;
      if (db.noLinking) return refuse(404, 'manual_linking_disabled', 'Manual linking is disabled');
      return json(200, { url: `https://accounts.google.test/auth?link=${me.id}&${query}` });
    }
    return refuse(404, 'not_found', path);
  }

  /**
   * What happens at Google, for a test: given the address the app sent the
   * browser to and who the person is there, the address it comes back to.
   */
  async function google(address, { email, sub = `g_${email}`, deny = false } = {}) {
    const u = new URL(address);
    const q = u.searchParams;
    const back = new URL(q.get('redirect_to'));
    const wrong = (code, text) => { back.hash = `error=server_error&error_code=${code}&error_description=${encodeURIComponent(text)}`; return back.href; };
    if (deny) { back.hash = 'error=access_denied&error_description=The+user+denied+the+request'; return back.href; }
    const owner = [...db.users.values()].find((x) => x.google === sub);
    let user;
    if (q.get('link')) {
      user = db.users.get(q.get('link'));
      if (owner) return wrong('identity_already_exists', 'Identity is already linked to another user');
      if (!user.email) {
        if (byEmail(email)) return wrong('email_exists', 'A user with this email address has already been registered');
        Object.assign(user, { email, confirmed: true, anonymous: false });
      }
    } else user = owner || byEmail(email) || make({ email });
    Object.assign(user, { google: sub, confirmed: true });
    if (!user.providers.includes('google')) user.providers.push('google');
    const code = uuid();
    db.codes.set(code, { user: user.id, challenge: q.get('code_challenge') });
    back.searchParams.set('code', code);
    return back.href;
  }

  // --------------------------------------------------------------- database
  function rest(method, path, query, body, headers) {
    const c = claimsOf(headers);
    if (!c) return json(401, { code: 'PGRST301', message: 'JWT expired' });
    const denied = () => json(403, { code: '42501', message: 'new row violates row-level security policy' });
    if (path === 'planner_state') {
      const may = c.is_anonymous || registeredAccount(c);
      const row = may ? db.plans.get(c.sub) : null;
      const prefer = headers.prefer || '';
      const want = query.get('updated_at')?.replace(/^eq\./, '');
      if (method === 'GET') return json(200, row ? [{ data: structuredClone(row.data), updated_at: row.updated_at }] : []);
      if (!may) return denied();
      if (!db.users.has(c.sub)) return json(409, { code: '23503', message: 'insert or update on table "planner_state" violates foreign key constraint' });
      if (method === 'PATCH') {
        if (!row || (want && +new Date(want) !== +new Date(row.updated_at))) return json(200, []);
        Object.assign(row, { data: structuredClone(body.data), updated_at: body.updated_at });
        return json(200, [{ updated_at: row.updated_at }]);
      }
      if (row && prefer.includes('ignore-duplicates')) return json(201, []);
      db.plans.set(c.sub, { data: structuredClone(body.data), updated_at: body.updated_at });
      return json(201, [{ updated_at: body.updated_at }]);
    }
    if (path === 'registrations') return json(200, !c.is_anonymous && db.registered.has(c.sub) ? [{ confirmed_at: 'x' }] : []);
    if (path === 'profiles') { if (!registeredAccount(c)) return denied(); if (method === 'POST') db.names.set(c.sub, body.name); return json(method === 'POST' ? 201 : 200, []); }
    const said = (message) => json(400, { code: 'P0001', message });
    if (path === 'rpc/complete_registration') {
      if (c.is_anonymous || !db.users.has(c.sub)) return said('Add an email or Google to this guest week first');
      if (!db.registered.has(c.sub)) db.registered.set(c.sub, { policy: body.p_policy, from_guest: !!body.p_from_guest });
      return json(204);
    }
    if (path === 'rpc/delete_my_account') {
      if (body.confirmation !== 'DELETE') return said('Deleting an account needs to be confirmed. Reload Cadence, or update the extension, and try again.');
      const last = Math.max(0, ...c.amr.map((a) => a.timestamp));
      if (!c.is_anonymous && now() - last > 600) return said('Sign in again to delete your account.');
      db.users.delete(c.sub); db.plans.delete(c.sub); db.registered.delete(c.sub); db.names.delete(c.sub);
      return json(204);
    }
    return json(200, []);
  }

  // ---------------------------------------------------------------- fetch()
  const real = window.fetch.bind(window);
  const answer = async (input, init = {}) => {
    const url = new URL(input instanceof URL ? input.href : typeof input === 'string' ? input : input.url, location.href);
    if (!url.href.startsWith(base)) return real(input, init);
    const method = (init.method || 'GET').toUpperCase();
    const [, kind, path] = url.href.slice(base.length).split('?')[0].match(/^\/(auth|rest)\/v1\/(.*)$/) || [];
    const name = `${method} ${kind}/${path}${url.search}`;
    db.calls.push(name);
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    let body = {};
    try { body = init.body ? JSON.parse(init.body) : {}; } catch { body = {}; }
    const i = plan.findIndex((f) => name.includes(f.match));
    const f = i < 0 ? null : plan[i];
    if (f && !f.always) plan.splice(i, 1);
    if (f?.wait) await f.wait;
    if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    if (f?.offline) throw new TypeError('Failed to fetch');
    if (f?.html) return new Response('<html><body>Blocked by your school</body></html>', { status: f.html, headers: { 'content-type': 'text/html' } });
    if (f?.status) return refuse(f.status, f.code, f.msg);
    const res = kind === 'auth' ? await auth(method, path, url.searchParams, body, headers) : rest(method, path, url.searchParams, body, headers);
    if (f?.lost) throw new TypeError('Failed to fetch');
    return res;
  };
  window.fetch = answer;

  return {
    db, google, byEmail,
    /** An account that already exists, with a plan if one is given. */
    account({ email, password = 'correct horse', data = null, at = '2026-12-01T00:00:00.000Z', google: sub = null, registered = true, providers = null }) {
      const u = make({ email, password, confirmed: true, google: sub, providers: providers || ['email', ...(sub ? ['google'] : [])] });
      if (data) db.plans.set(u.id, { data: structuredClone(data), updated_at: at });
      if (registered) db.registered.set(u.id, { policy: 'before' });
      return u;
    },
    fail(match, how) { plan.push({ match, ...how }); },
    hold(match) { let release; const wait = new Promise((r) => { release = r; }); plan.push({ match, wait }); return release; },
    calm() { plan = []; },
    count: (match) => db.calls.filter((c) => c.includes(match)).length,
    reset() { for (const k of ['users', 'plans', 'registered', 'names', 'sessions', 'refresh', 'codes']) db[k].clear(); db.mail.length = 0; db.calls.length = 0; db.minutes = 0; db.noLinking = false; plan = []; }
  };
}
