// Accounts and sync.
//
// An account is made with an email and the code Supabase sends to it (a
// one-time passcode), which proves the address is the person's, and then a
// password is set on it. After that, signing in is the email and that
// password. The emailed code still works as a way in, for a forgotten
// password or an account made before passwords. Passwords go only to
// Supabase, which keeps them hashed; nothing here stores one. Where a
// project's email carries a link instead of a code, opening the link signs in
// too (see sessionFromLink). Once signed in, the plan is kept
// in one row that only its owner can read (see supabase/schema.sql), which is
// what lets the Chrome extension and the website show the same week: the
// extension can read Canvas, the website can't, and the row is how what one
// learns reaches the other.
//
// Raw fetch against Supabase's documented REST endpoints rather than their
// SDK: this project has no build step, and an extension can't load remote code.

import { DEFAULT_STATE, withLock } from './store.js';

const OFFLINE = 'Could not reach your account. Check your connection.';
// How long one request to the account may take. A request that never
// answered held up every save after it, on every open page.
const REQUEST_MS = 15000;

/** fetch, given up after REQUEST_MS (the answer's body is read by the caller
    within the same time, through the same signal). */
function timed(url, init = {}) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), REQUEST_MS);
  return { request: fetch(url, { ...init, signal: stop.signal }), done: () => clearTimeout(timer) };
}

// What Supabase's sign-in service says when it refuses, in words for the
// person at the screen. Keyed by its error_code; anything not listed is shown
// as the service worded it.
const AUTH_ERRORS = {
  over_email_send_rate_limit: 'Too many sign-in emails were asked for just now. Wait a few minutes, then try again.',
  over_request_rate_limit: 'Too many tries in a row. Wait a minute, then try again.',
  email_address_not_authorized: 'This copy of Cadence cannot send email to that address yet. Whoever runs it has to finish setting up its email. Until then, start with just a name below.',
  email_address_invalid: 'That email address was not accepted. Check it for a typo.',
  otp_expired: 'That code is wrong or has run out. Check it, or send a new one.',
  otp_disabled: 'Email sign-in is switched off for this copy of Cadence.',
  signup_disabled: 'New accounts are switched off for this copy of Cadence.',
  email_provider_disabled: 'Email sign-in is switched off for this copy of Cadence.',
  invalid_credentials: 'That email and password do not match. If you have not set a password yet, or forgot it, use "Email me a code" instead.',
  email_not_confirmed: 'This email has not been checked yet. Use "Email me a code" to finish signing in.',
  weak_password: 'That password is too easy to guess. Make it longer, or mix in numbers and symbols.',
  same_password: 'That is already your password. Choose a different one.',
  reauthentication_not_valid: 'That code is wrong or has run out. Check it, or send a new one.',
  reauthentication_needed: 'To change your password, Cadence has to email you a code first.',
  // Signing in a second way, or with Google (docs/GOOGLE_SIGN_IN.md).
  email_exists: 'There is already a Cadence account with that email.',
  identity_already_exists: 'That Google account already belongs to another Cadence account. Sign in with it instead.',
  manual_linking_disabled: 'Google cannot be added here yet. Use an email instead.',
  provider_disabled: 'Google sign-in is not switched on for this copy of Cadence.',
  flow_state_not_found: 'That sign-in took too long or was already used. Try again.',
  flow_state_expired: 'That sign-in took too long or was already used. Try again.',
  bad_code_verifier: 'That sign-in was started in another tab or browser. Try again here.',
  anonymous_provider_disabled: 'Using Cadence as a guest is switched off for this copy. Create an account instead.',
  user_not_found: 'This account no longer exists.'
};
/**
 * A database error in plain words. The sentences schema.sql raises on purpose
 * ("That invite code is invalid...", code P0001) are written for the student
 * and shown as they are; anything else (a constraint's name, a table, a
 * Postgres message) is not, and gets a plain sentence instead, the original
 * kept on the error as `detail`.
 */
function restMessage(data, status) {
  if (data?.code === 'P0001' && data.message) return String(data.message);
  if (status === 401) return 'Your session ended. Sign in again.';
  if (status === 429) return AUTH_ERRORS.over_request_rate_limit;
  if (status >= 500) return 'Could not reach your account just now. Try again in a moment.';
  if (['23514', '22001', '54000'].includes(data?.code)) return 'That is larger than Cadence can save. Shorten it and try again.';
  return `Sync failed (${status})`;
}

// A sign-in error in plain words: ours for the codes we know, else what the server said.
const authMessage = (data, status) => AUTH_ERRORS[data.error_code]
  || (status === 429 ? AUTH_ERRORS.over_request_rate_limit : '')
  || data.msg || data.error_description || data.message || `Sign-in failed (${status})`;

/**
 * What a sign-in link leaves in the address when it is opened: either a
 * session, or the reason there is none. Returns null when the address holds
 * neither, which is every ordinary visit.
 */
export function sessionFromLink(hash) {
  const q = new URLSearchParams(String(hash || '').replace(/^#/, ''));
  if (q.get('access_token') && q.get('refresh_token')) {
    return { access_token: q.get('access_token'), refresh_token: q.get('refresh_token'), expires_in: Number(q.get('expires_in')) || 3600 };
  }
  if (q.get('error') || q.get('error_code')) {
    // A link can be used once and lasts an hour; either way the fix is the same.
    return { error: 'That sign-in link has run out or was already used. Ask for a new email.' };
  }
  return null;
}

/** Who a session is for, as kept here: the ID, the email, whether it is a
    guest, and the ways it can sign in ("email", "google"). */
const whoFrom = (u) => ({ id: u.id, email: u.email || '', anonymous: !!u.is_anonymous, providers: Array.isArray(u.app_metadata?.providers) ? u.app_metadata.providers : [] });

/** The account's copy is not the version this device last saw. */
export class PlanChanged extends Error {
  constructor() { super('Your plan was changed somewhere else.'); this.changed = true; }
}

/** The connection to the account (Supabase): signing in with a password or an
    emailed code, setting the password, keeping the session fresh, and reading
    and writing the saved plan. `onSession` is told whenever the session changes, so it can be kept.
    `stored` reads the session as saved for every page now (another open page
    may have renewed it since this one loaded). */
export function createCloud({ url, anonKey, session = null, onSession = () => {}, stored = null }) {
  const base = String(url || '').replace(/\/+$/, '');
  let current = session;

  const headers = (auth = true) => ({
    apikey: anonKey,
    'content-type': 'application/json',
    ...(auth && current?.access_token ? { authorization: `Bearer ${current.access_token}` } : {})
  });

  /** A call to the sign-in service, with errors in plain words and a clear one when offline. */
  async function authCall(path, body, { method = 'POST', auth = false } = {}) {
    const call = timed(`${base}/auth/v1/${path}`, { method, headers: headers(auth), body: body == null ? undefined : JSON.stringify(body) });
    let res, data;
    try {
      res = await call.request;
      data = await res.json().catch(() => ({}));
    } catch { throw Object.assign(new Error(OFFLINE), { offline: true }); } finally { call.done(); }
    // `said`: Supabase itself refused, not something in the way (a school's web
    // filter answers 403 with a page of its own, which must not end a session).
    if (!res.ok) throw Object.assign(new Error(authMessage(data, res.status)), { status: res.status, code: data.error_code || '', said: !!(data.error_code || data.msg || data.error_description || data.error) });
    return data;
  }

  // The saving of the last session passed to onSession, when it returns one.
  let lastSave = null;
  /** Keeps a new session (and passes it to onSession). */
  function keep(data) {
    current = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: Date.now() + (data.expires_in || 3600) * 1000,
      user: data.user ? whoFrom(data.user) : current?.user
    };
    lastSave = onSession(current);
    return current;
  }

  /** A token that is good for at least another minute, refreshing if needed. */
  let refreshing = null;
  // The session as saved for every page, when it is a different, newer one.
  const newerStored = async () => {
    const s = await (stored ? stored().catch(() => null) : null);
    return s?.refresh_token && s.refresh_token !== current?.refresh_token ? s : null;
  };
  /** Makes sure the session is good for at least another minute, renewing it if not. */
  async function fresh() {
    if (!current) throw new Error('Sign in first');
    if (Date.now() > (current.expires_at || 0) - 60000) {
      // One refresh at a time, across every open page: a refresh token can
      // be used once, so two pages renewing with the same one signed every
      // page out (Supabase takes the reuse as a stolen token). Whoever goes
      // second finds the session the first one saved and uses that.
      refreshing ||= withLock('cadence-auth', async () => {
        const newer = await newerStored();
        if (newer) current = newer;
        if (Date.now() <= (current.expires_at || 0) - 60000) return current;
        try {
          const renewed = keep(await authCall('token?grant_type=refresh_token', { refresh_token: current.refresh_token }));
          // Saved for the other pages before the lock is let go, or the next
          // page in line would read the old one and use it again.
          await Promise.resolve(lastSave).catch(() => {});
          return renewed;
        } catch (e) {
          // Refused because another page renewed it in the meantime: use theirs.
          const theirs = e.status >= 400 && e.status < 500 ? await newerStored() : null;
          if (theirs) { current = theirs; return current; }
          throw e;
        }
      }).finally(() => { refreshing = null; });
      try {
        await refreshing;
      } catch (e) {
        // Only the service saying "this token is no good" ends the session.
        // Being offline, or the service having a bad minute, does not: the
        // session is kept and the next attempt tries again.
        if (e.said && e.status >= 400 && e.status < 500 && e.status !== 429) {
          current = null;
          onSession(null);
          throw new Error('Your session ended. Sign in again.');
        }
        throw Object.assign(new Error(OFFLINE), { offline: true });
      }
    }
    if (!current) throw new Error('Sign in first');
    return current.access_token;
  }

  /** A database call as the signed-in student. */
  async function rest(path, { method = 'GET', body, prefer } = {}) {
    await fresh();
    const call = timed(`${base}/rest/v1/${path}`, {
      method,
      headers: { ...headers(), ...(prefer ? { prefer } : {}) },
      body: body == null ? undefined : JSON.stringify(body)
    });
    let res, text;
    try {
      res = await call.request;
      text = await res.text();
    } catch { throw Object.assign(new Error(OFFLINE), { offline: true }); } finally { call.done(); }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) throw Object.assign(new Error(restMessage(data, res.status)), { status: res.status, code: data?.code || '', detail: data?.message || '' });
    return data;
  }

  return {
    get signedIn() { return !!current; },
    get session() { return current; },
    user: () => (current?.user ? { id: current.user.id, email: current.user.email || '', anonymous: !!current.user.anonymous, providers: [...(current.user.providers || [])] } : null),
    token: fresh,
    rest,

    /** Takes up a session saved by another page (or set aside earlier), without asking anyone. */
    resume(session) { current = session?.access_token && session?.refresh_token ? session : null; return !!current; },

    /** A guest: a Supabase anonymous account, with nothing but an ID. */
    async startGuest() { return keep(await authCall('signup', { data: {} })); },

    /**
     * Adds an email to the guest signed in here. Supabase emails a code, and the
     * guest keeps its ID once the code is typed (confirmEmail). Throws with code
     * 'email_exists' when the address already has an account.
     */
    async addEmail(email, returnTo = '') {
      await fresh();
      await authCall(`user${returnTo ? `?redirect_to=${encodeURIComponent(returnTo)}` : ''}`, { email }, { method: 'PUT', auth: true });
    },
    /** The code sent by addEmail: the same account, now with an email and no longer a guest. */
    async confirmEmail(email, code) {
      keep(await authCall('verify', { type: 'email_change', email, token: String(code).trim() }));
      return current;
    },

    /** A new token now, whatever the old one's time: what the account is has changed (a guest got an email). */
    async renew() {
      if (!current) throw new Error('Sign in first');
      current = { ...current, expires_at: 0 };
      await fresh();
      return this.user();
    },

    /** Does the account signed in here still exist? true, false, or null when that cannot be told. */
    async exists() {
      if (!current) return null;
      try { await authCall('user', null, { method: 'GET', auth: true }); return true; }
      catch (e) { return e.said && [401, 403, 404].includes(e.status) && e.code !== 'bad_jwt' ? false : null; }
    },

    /** Where to send the browser to sign in with Google (PKCE: `challenge` is the hash of a secret kept by the caller). */
    googleUrl({ challenge, redirectTo, hint = '', prompt = 'select_account' }) {
      const q = new URLSearchParams({ provider: 'google', redirect_to: redirectTo, code_challenge: challenge, code_challenge_method: 's256', prompt });
      if (hint) q.set('login_hint', hint);
      return `${base}/auth/v1/authorize?${q}`;
    },
    /** The same, to add Google to the account (or guest) signed in here, keeping its ID. */
    async linkUrl({ challenge, redirectTo }) {
      await fresh();
      const q = new URLSearchParams({ provider: 'google', redirect_to: redirectTo, code_challenge: challenge, code_challenge_method: 's256', skip_http_redirect: 'true', prompt: 'select_account' });
      const got = await authCall(`user/identities/authorize?${q}`, null, { method: 'GET', auth: true });
      if (!got?.url) throw new Error('Google could not be reached. Try again.');
      return got.url;
    },
    /** The code Google's sign-in came back with, and the secret, for a session. */
    async exchange(code, verifier) {
      keep(await authCall('token?grant_type=pkce', { auth_code: code, code_verifier: verifier }));
      return current;
    },

    /** Has this account confirmed it is 13 or older and agreed to the terms (supabase/schema.sql registrations)? */
    async registered() {
      const rows = await rest('registrations?select=confirmed_at');
      return Array.isArray(rows) && rows.length > 0;
    },
    /** Records that it has, for the policy version agreed to. */
    register({ policy, fromGuest = false }) {
      return rest('rpc/complete_registration', { method: 'POST', body: { p_policy: String(policy || ''), p_from_guest: !!fromGuest } });
    },
    /** Deletes the account signed in here. The database checks the word and how recently it was signed in to. */
    deleteAccount(confirmation) {
      return rest('rpc/delete_my_account', { method: 'POST', body: { confirmation } });
    },

    /**
     * Step one: email a code. `returnTo` is where a sign-in link should come
     * back to, for projects whose email carries a link; it has to be on the
     * project's list of allowed addresses or Supabase uses its own default.
     */
    sendCode: (email, returnTo = '', { create = true } = {}) => authCall(`otp${returnTo ? `?redirect_to=${encodeURIComponent(returnTo)}` : ''}`, { email, create_user: create })
      .then(() => ({ sent: true })),

    /** Step two: trade the code for a session. */
    async verify(email, code, name) {
      keep(await authCall('verify', { type: 'email', email, token: String(code).trim() }));
      if (name) {
        // The profile row is what partners and clubs see; failing to write it
        // shouldn't undo a successful sign-in.
        try { await rest('profiles', { method: 'POST', body: { id: current.user.id, name }, prefer: 'resolution=merge-duplicates' }); } catch { /* retried on next save */ }
      }
      return current;
    },

    /** Sign in with the email and the password set on the account. */
    async signInWithPassword(email, password) {
      keep(await authCall('token?grant_type=password', { email, password }));
      return current;
    },

    /**
     * Set or change the signed-in account's password. Straight after signing
     * in this just works. Later on, a project can ask for proof first: the
     * error then has code 'reauthentication_needed', and the change goes
     * through with `nonce`, the code sendPasswordCode() emails.
     */
    async setPassword(password, nonce = '') {
      await fresh();
      await authCall('user', nonce ? { password, nonce: String(nonce).trim() } : { password }, { method: 'PUT', auth: true });
    },

    /** Email the signed-in person a code for changing their password. */
    async sendPasswordCode() {
      await fresh();
      await authCall('reauthenticate', null, { method: 'GET', auth: true });
    },

    /**
     * The other way in: a session handed over by a sign-in link. The link
     * says nothing about whose it is, so the account is asked before the
     * session is kept; a token that Supabase does not vouch for is dropped.
     */
    async adoptLink(link, { onlyFor = null, expectEmail } = {}) {
      let res;
      try { res = await fetch(`${base}/auth/v1/user`, { headers: { apikey: anonKey, authorization: `Bearer ${link.access_token}` } }); }
      catch { throw Object.assign(new Error(OFFLINE), { offline: true }); }
      const user = await res.json().catch(() => ({}));
      if (!res.ok || !user.id) throw new Error('That sign-in link did not work. Ask for a new email.');
      // A link for one account must not quietly take over a browser that is
      // signed in to another: the plan on screen would be saved over theirs.
      if (onlyFor && user.id !== onlyFor) throw new Error('This browser is signed in to a different account. Sign out here first, then open the link again.');
      // And a link this browser did not ask for (expectEmail: the address a
      // code was sent to from here in the last hour, or '') is refused:
      // anyone can make a link holding their own account's session, and
      // opening it would sign this browser in to their account and save this
      // device's plan into it.
      if (expectEmail !== undefined && (!expectEmail || String(user.email || '').toLowerCase() !== String(expectEmail).toLowerCase())) {
        throw new Error('This sign-in link was not asked for in this browser. To sign in here, type your email and use the code Cadence sends you.');
      }
      return keep({ ...link, user });
    },

    /** The name partners and clubs see. */
    setName: (name) => rest('profiles', { method: 'POST', body: { id: current.user.id, name }, prefer: 'resolution=merge-duplicates' }),

    /** Lets go of the session held here, telling no one: another page on
        this device already signed it out. */
    async forget() { current = null; },

    async signOut() {
      const token = current?.access_token;
      current = null;
      onSession(null);
      if (token) {
        // scope=local: signing out here leaves the person's other devices signed in.
        try { await fetch(`${base}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: anonKey, authorization: `Bearer ${token}` } }); } catch { /* already signed out locally */ }
      }
    },

    /** The saved plan for this account, or null when there isn't one yet. */
    async pull() {
      if (!current) throw new Error('Sign in first');
      const rows = await rest(`planner_state?select=data,updated_at&user_id=eq.${current.user.id}`);
      const row = Array.isArray(rows) ? rows[0] : null;
      return row ? { data: row.data, editedAt: row.updated_at } : null;
    },

    /** When the account's copy was last saved, without downloading it. */
    async head() {
      if (!current) throw new Error('Sign in first');
      const rows = await rest(`planner_state?select=updated_at&user_id=eq.${current.user.id}`);
      return Array.isArray(rows) && rows[0] ? rows[0].updated_at : null;
    },

    /**
     * Save the plan, but only over the version this device last saw.
     *
     * `expect` is that version's timestamp, or null when the account had no
     * plan. The check and the write are one statement on the server, so two
     * devices saving at the same moment cannot both win; the loser gets
     * PlanChanged and has to look at what is there before trying again.
     * `force` skips the check, for when the person has chosen this plan.
     */
    async push(state, { expect = null, force = false } = {}) {
      if (!current) throw new Error('Sign in first');
      const id = current.user.id;
      const at = new Date(state.editedAt || Date.now()).toISOString();
      const data = portable(state);
      if (force) {
        await rest('planner_state', { method: 'POST', body: { user_id: id, data, updated_at: at }, prefer: 'resolution=merge-duplicates,return=minimal' });
        return at;
      }
      const rows = expect
        ? await rest(`planner_state?user_id=eq.${id}&updated_at=eq.${encodeURIComponent(new Date(expect).toISOString())}&select=updated_at`,
          { method: 'PATCH', body: { data, updated_at: at }, prefer: 'return=representation' })
        : await rest('planner_state?select=updated_at',
          { method: 'POST', body: { user_id: id, data, updated_at: at }, prefer: 'resolution=ignore-duplicates,return=representation' });
      if (!Array.isArray(rows) || !rows.length) throw new PlanChanged();
      return at;
    }
  };
}

/**
 * A hidden anonymous account for someone using Cadence with only a name, so
 * the assistant's server function (netlify/functions/agent.mjs) can count
 * their requests. It has a random id and nothing else: the database refuses it
 * everything but being counted (supabase/schema.sql). It is kept in this
 * browser only, apart from the plan, and is never used for sync.
 * @returns {() => Promise<string>} a function that gives a current access token
 */
export function anonymousToken({ url, key, storage = globalThis.localStorage }) {
  const base = String(url || '').replace(/\/+$/, '');
  const SLOT = 'cadence.assistant-session';
  const read = () => { try { return JSON.parse(storage?.getItem(SLOT) || 'null'); } catch { return null; } };
  const write = (s) => { try { storage?.setItem(SLOT, JSON.stringify(s)); } catch { /* private window: kept for this page only */ } };
  let held = null;
  const keep = (data) => {
    if (!data?.access_token || !data?.refresh_token) throw new Error('No session came back');
    held = { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000 };
    write(held);
    return held.access_token;
  };
  const post = async (path, body) => {
    const res = await fetch(`${base}/auth/v1/${path}`, { method: 'POST', headers: { apikey: key, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.msg || data?.error_description || `The assistant could not start (${res.status})`);
    return data;
  };
  let pending = null;
  return () => (pending ||= (async () => {
    const s = held || read();
    if (s?.access_token && s.expires_at - 60000 > Date.now()) return s.access_token;
    if (s?.refresh_token) {
      try { return keep(await post('token?grant_type=refresh_token', { refresh_token: s.refresh_token })); } catch { /* removed or expired: start a new one */ }
    }
    return keep(await post('signup', { data: {} }));
  })().finally(() => { pending = null; }));
}

/**
 * The part of a plan that should follow someone between devices.
 *
 * Left behind on purpose: the session itself, anything that is a credential
 * or a link that works like one (the assistant key, Google's access tokens for
 * Calendar and Gmail, the Canvas feed link), everything fetched from a
 * connected calendar, and the computed plan, which is rebuilt on load anyway. Connections to other
 * services are made per device and stay on that device; the privacy policy
 * says so, and this function is what makes it true.
 */
export function portable(state) {
  const out = structuredClone(state);
  delete out.cloud;
  delete out.plan;
  delete out.ranked;
  delete out.sync;
  delete out.gmail;
  out.sources = structuredClone(DEFAULT_STATE.sources);
  if (out.settings) { delete out.settings.apiKey; out.settings.useAI = false; }
  for (const t of Object.values(out.tasks || {})) { delete t.guideData; delete t.pushToGoogle; }
  for (const c of out.commitments || []) delete c.pushToGoogle;
  return out;
}

/**
 * A short fingerprint of a plan as the account would hold it, the same for
 * the same content whatever order its keys come back in (the database keeps
 * them in its own order). Used to recognise this device's own save whose
 * answer was lost. Kept on the device only.
 */
export function planPrint(plan) {
  const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]`
    : v && typeof v === 'object' ? `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`
      : JSON.stringify(v ?? null));
  const text = canon(plan);
  // cyrb53: a fast 53-bit string hash; a match by accident is not a concern here.
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}${text.length.toString(16)}`;
}

/** Lay a plan from the cloud over this device, keeping what belongs to the device. */
export function adopt(local, remote) {
  const next = structuredClone(remote);
  // "Add to Google Calendar" is chosen per device (portable() leaves it out),
  // so it is put back here by id. Taking the account's plan without it made
  // the next push find nothing chosen and delete every Cadence event on Google.
  for (const [id, t] of Object.entries(next.tasks || {})) if (local.tasks?.[id]?.pushToGoogle && t) t.pushToGoogle = true;
  const chose = new Set((local.commitments || []).filter((c) => c?.pushToGoogle).map((c) => c.id));
  for (const c of next.commitments || []) if (c && chose.has(c.id)) c.pushToGoogle = true;
  next.cloud = local.cloud;
  next.sources = structuredClone(local.sources || DEFAULT_STATE.sources);
  next.gmail = structuredClone(local.gmail || DEFAULT_STATE.gmail);
  next.settings = { ...remote.settings, apiKey: local.settings?.apiKey || '', useAI: !!local.settings?.useAI && !!local.settings?.apiKey };
  // A tour already seen on this device is not shown again because the account's copy was older.
  if (local.tourSeen === true) next.tourSeen = true;
  return next;
}

/** Does this plan hold anything a person made, as opposed to an empty start? */
export function hasSubstance(state) {
  return Object.keys(state.tasks || {}).length > 0
    || (state.commitments || []).length > 0
    || (state.busy || []).length > 0
    || (state.checkins || []).length > 0;
}
