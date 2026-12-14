// POST /api/inbound-mail   (from the mail service only, cloudflare/email-worker.js)
//
// One email that a student's email account forwarded to their Cadence address
// (<12 letters>@cadencestudy.com). The body is the email as it arrived (raw
// MIME); the headers say who it was for and from, and carry the mail
// service's secret.
//
// What happens to it (src/lib/forwarded.js):
//   1. The address is looked up, with the secret, in the database
//      (forwarding_inbox). No such address: 404, and the mail service refuses
//      the email. The secret wrong: 401. Over 100 emails today: 429.
//   2. The email is read in memory: its text, sender and subject.
//   3. If it is an email provider's "confirm this forwarding address" email,
//      only its code is kept. Otherwise the events in it are found by rules
//      (no AI model), in the student's time zone, and up to five are kept,
//      each with the sentence it came from.
//   4. Those are saved (deliver_forwarded_mail). The email is not saved, not
//      logged, and not sent anywhere else.
//
// Environment variables (Netlify > Project configuration > Environment
// variables): SUPABASE_URL and SUPABASE_KEY, the same two the assistant uses.
// The secret is not one of them: the mail service sends it with each email,
// and the database checks it against the hash it holds (set_mail_delivery_key).

import { tokenOf, readEmail, confirmationCode, emailId, eventsIn, FORWARD_LIMITS } from '../../src/lib/forwarded.js';

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** Call one of the database's mail functions. */
async function rpc(fetchFn, base, key, name, args) {
  const res = await fetchFn(`${base}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(args)
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { ok: res.ok, status: res.status, data };
}

/** The handler, with what it reaches passed in so tests can stand in for them. */
export async function handle(req, { fetchFn = fetch, env = process.env, now = () => new Date() } = {}) {
  if (req.method !== 'POST') return json(405, { error: 'Use POST.' });
  const secret = req.headers.get('x-cadence-mail-key') || '';
  const token = tokenOf(req.headers.get('x-cadence-mail-to'));
  if (!secret) return json(401, { error: 'not allowed' });
  if (!token) return json(404, { error: 'no such address' });
  const length = Number(req.headers.get('content-length') || 0);
  if (length > FORWARD_LIMITS.rawBytes) return json(413, { error: 'too big' });

  const base = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = env.SUPABASE_KEY || env.SUPABASE_ANON_KEY;
  if (!base || !key) return json(500, { error: 'not set up' });

  const inbox = await rpc(fetchFn, base, key, 'forwarding_inbox', { p_key: secret, p_token: token });
  if (!inbox.ok) return json(inbox.status === 401 || inbox.status === 403 || inbox.data?.code === '42501' ? 401 : 502, { error: 'not allowed' });
  if (!inbox.data) return json(404, { error: 'no such address' });
  if (inbox.data.full) return json(429, { error: 'too many emails today' });

  const buf = await req.arrayBuffer();
  if (buf.byteLength > FORWARD_LIMITS.rawBytes) return json(413, { error: 'too big' });
  // One character per byte; each part is decoded in its own character set later.
  let bin = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));

  const email = readEmail(bin);
  const code = confirmationCode(email, req.headers.get('x-cadence-mail-from'));
  const events = code ? [] : await eventsIn(email, await emailId(email, bin), { tz: inbox.data.tz, now: now() });
  const saved = await rpc(fetchFn, base, key, 'deliver_forwarded_mail', { p_key: secret, p_token: token, p_events: events, p_confirm: code });
  if (!saved.ok) return json(502, { error: 'could not save' });
  return json(200, { ok: true, events: Number(saved.data) || 0, confirmation: !!code });
}

export default (req) => handle(req);

export const config = { path: '/api/inbound-mail' };
