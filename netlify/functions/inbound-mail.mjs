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
//      only its code or link is kept. Otherwise its sender's name, subject and text go
//      to an AI model on Groq (groqFinder), which lists the events; each is
//      checked against the email, in the student's time zone. When Groq is not
//      set up or cannot be reached, rules find them. Up to five are kept, each
//      with the sentence it came from.
//   4. Those are saved (deliver_forwarded_mail). The email is not saved or
//      logged, and goes nowhere else.
//
// Environment variables (Netlify > Project configuration > Environment
// variables): SUPABASE_URL and SUPABASE_KEY, the same two the assistant uses;
// GROQ_API_KEY with GROQ_RETENTION=zero for the AI model (GROQ_MODEL optional).
// The secret is not one of them: the mail service sends it with each email,
// and the database checks it against the hash it holds (set_mail_delivery_key).

import { tokenOf, readEmail, isConfirmation, confirmationProof, emailId, eventsIn, FORWARD_LIMITS } from '../../src/lib/forwarded.js';
import { MODEL_RULES, promptFor, MAIL_LIMITS, KINDS } from '../../src/lib/mailEvents.js';
import { GROQ_MODEL, GROQ_PRODUCTION_MODELS, GROQ_URL, reasoningFor } from '../../src/lib/groq.js';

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

// Netlify ends a function at ten seconds, so the model gets six and the rules
// still have time to run.
const MODEL_MS = 6000;
const SHAPE = ` Make each title say what the event is about, from the email's words and subject: who or what it is for, such as "Robotics build meeting", "Swim practice" or "Chemistry lab report due", never only "Meeting" or "Event". Keep it under 60 characters. Answer with JSON only, in this shape: {"events":[{"title":"","date":"YYYY-MM-DD","start":"HH:MM or empty","end":"HH:MM or empty","kind":"${KINDS.join('|')}","quote":""}]}`;

/**
 * Who reads the email for events: Groq, and only once the site's owner has
 * said its zero data retention setting is on (GROQ_RETENTION=zero), and only
 * on a production model, which Groq's data terms cover. Otherwise null, and
 * the rules read it.
 */
export function groqFinder(env, fetchFn) {
  if (!env.GROQ_API_KEY || env.GROQ_RETENTION !== 'zero') return null;
  const wanted = String(env.GROQ_MODEL || '').trim();
  const model = GROQ_PRODUCTION_MODELS.includes(wanted) ? wanted : GROQ_MODEL;
  return async (message, { now }) => {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), MODEL_MS);
    try {
      const res = await fetchFn(GROQ_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.GROQ_API_KEY}` },
        body: JSON.stringify({
          model,
          messages: [{ role: 'system', content: MODEL_RULES + SHAPE }, { role: 'user', content: promptFor(message, now, 'md') }],
          response_format: { type: 'json_object' },
          temperature: 0,
          max_completion_tokens: 1200,
          ...reasoningFor(model)
        }),
        signal: stop.signal
      });
      if (!res.ok) throw new Error(`Groq answered ${res.status}`);
      const answer = (await res.json())?.choices?.[0]?.message?.content;
      if (typeof answer !== 'string' || answer.length > MAIL_LIMITS.outputChars) throw new Error('Unexpected answer');
      const events = JSON.parse(answer)?.events;
      if (!Array.isArray(events)) throw new Error('Unexpected answer');
      return events.slice(0, MAIL_LIMITS.perMessage * 2);
    } finally {
      clearTimeout(timer);
    }
  };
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
  // Google's "confirm this forwarding address" email is kept only for its code
  // or link, and never read for events, even when neither is found.
  const from = req.headers.get('x-cadence-mail-from');
  const proof = confirmationProof(email, from, bin);
  const events = isConfirmation(email, from) ? [] : await eventsIn(email, await emailId(email, bin), { tz: inbox.data.tz, now: now(), find: groqFinder(env, fetchFn) });
  const saved = await rpc(fetchFn, base, key, 'deliver_forwarded_mail', { p_key: secret, p_token: token, p_events: events, p_confirm: proof });
  if (!saved.ok) return json(502, { error: 'could not save' });
  return json(200, { ok: true, events: Number(saved.data) || 0, confirmation: !!proof });
}

export default (req) => handle(req);

export const config = { path: '/api/inbound-mail' };
