// POST /api/agent
//
// The assistant, for students who have not brought their own Anthropic key.
// It runs on the company named by `assistant` in src/config.js, and on no
// other: Groq ("groq", lib/groq.js translates the conversation both ways),
// Google's Gemini ("gemini", lib/gemini.js), or Anthropic's Claude ("claude").
// The privacy page names the company from that same setting, so the page and
// the server cannot disagree. Keys live in this function's environment and
// never reach a browser.
//
// A request is accepted only when all of these hold:
//   1. it carries a Supabase session token that Supabase itself confirms;
//   2. that account, and the site as a whole, are under today's limits
//      (counted in Postgres by bump_agent_usage(), which an account cannot
//      reset and new accounts cannot get round; see schema.sql);
//   3. the body is a list of messages within the size limits, or, for outline
//      mode ("/secret" in the assistant), one assignment within its limits.
// The model, the instructions and the tools are fixed here (lib/agentspec.js,
// lib/outline.js). A client sends messages, or an assignment, and nothing else.
//
// Environment variables, set in Netlify > Project configuration > Environment
// variables (never in netlify.toml, which functions cannot read, and never in
// the repository):
//   GROQ_API_KEY          for assistant: 'groq', the key from console.groq.com
//   GROQ_RETENTION        must be "zero": the owner's word that Groq's zero
//                         data retention setting is on (console.groq.com >
//                         Settings > Data Controls). The privacy page says
//                         Groq keeps nothing; without it Groq is not used.
//   GROQ_MODEL            optional, another Groq model (default in lib/groq.js)
//   GEMINI_API_KEY        for assistant: 'gemini', the key from Google AI Studio
//   GEMINI_TIER           "free" or "paid": which Google plan the key is on.
//                         Must be set, so that using Gemini is a decision.
//                         On the free plan Google may use what students type
//                         to improve its products and people at Google may
//                         read it; the privacy page says so.
//   GEMINI_MODEL          optional, another Gemini model (default in lib/gemini.js)
//   ANTHROPIC_API_KEY     for assistant: 'claude'
//   SUPABASE_URL          required, same value as src/config.js
//   SUPABASE_KEY          required: the publishable key, same value as
//                         supabaseKey in src/config.js (SUPABASE_ANON_KEY is
//                         read too, for projects set up before the rename)
//   AGENT_DAILY_LIMIT     optional, questions per account per day (default 60;
//                         the database also stops an email account at 60 and
//                         an anonymous one at 15, see bump_agent_usage)
//   AGENT_DAILY_TOTAL     optional, questions across all accounts per day
//                         (default 1500). Anonymous accounts together get at
//                         most 30% of it, so throwaway accounts cannot use up
//                         everyone's day. A question can take a few model
//                         requests while tools run; those are capped per
//                         account in the database, not counted here.

import { CONFIG } from '../../src/config.js';
import { API_URL, API_VERSION, BETAS, MODEL, requestBody, checkMessages, usesEmail } from '../../src/lib/agentspec.js';
import { GEMINI_MODEL, geminiUrl, geminiRequest, fromGemini, thinkingFor } from '../../src/lib/gemini.js';
import { GROQ_MODEL, GROQ_PRODUCTION_MODELS, GROQ_URL, groqRequest, fromGroq, reasoningFor } from '../../src/lib/groq.js';
import { pickProvider } from '../../src/lib/providers.js';
import { OUTLINE_SYSTEM, GEMINI_OUTLINE_SCHEMA, OUTLINE_TOOL, sanitizeOutline, checkAssignment, outlinePrompt } from '../../src/lib/outline.js';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-expose-headers': 'x-cadence-remaining',
  'access-control-max-age': '86400'
};

// A JSON reply that is never cached.
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });

// The browser gives up after twenty seconds (lib/agentllm.js proxyTransport),
// well inside Netlify's limit of sixty. So the whole request has eighteen: the
// database's calls each get a short limit of their own, the model gets what is
// left less a little, and that little is for giving the question back if the
// model fails.
const BUDGET_MS = 18000;
const DB_MS = 2000;
const REFUND_MS = 700;

/** A request to the database that gives up after `ms`, its answer read
    within the same time. Throws when the network fails or time runs out. */
async function dbCall(ms, url, init) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  try {
    const res = await fetch(url, { ...init, signal: stop.signal });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

/** How long a model may take: what is left of the request's eighteen seconds,
    less time to give the question back if it fails, and at least a second. */
const modelTime = (deadline) => Math.max(1000, deadline - Date.now() - REFUND_MS - 100);

// A reply the browser would only throw away: cut off, or (for a question)
// saying and doing nothing. It is not charged, like any other failure.
const unusable = (reply, isStep) => reply?.stop_reason === 'max_tokens'
  || (!isStep && !(reply?.content || []).some((b) => (b?.type === 'text' && String(b.text || '').trim()) || b?.type === 'tool_use'));

/** The assistant's server. Checks the student's sign-in, checks the request
    (a conversation, or outline mode for one assignment), counts it against
    the day's limits (per account, per site, and a share for accounts without
    an email), then asks the model this site names in src/config.js.
    Anything refused or failed is given back from the day's count. */
export default async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Use POST.' });
  const deadline = Date.now() + BUDGET_MS;

  const keys = { groq: process.env.GROQ_API_KEY, gemini: process.env.GEMINI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY };
  const picked = pickProvider(CONFIG.assistant, {
    keys, tier: process.env.GEMINI_TIER, retention: process.env.GROQ_RETENTION, emailToAssistant: CONFIG.emailToAssistant
  });
  const provider = picked.provider;
  // On Groq, email goes only to a production model: Groq's agreement treats
  // preview models as beta services outside its data processing terms.
  const email = picked.email && (provider !== 'groq' || GROQ_PRODUCTION_MODELS.includes(groqModel()));
  const supabaseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const anon = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!provider || !supabaseUrl || !anon) return json(503, { error: 'The assistant is not set up on this site yet.' });

  const auth = req.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+/.test(auth)) return json(401, { error: 'Sign in to use the assistant.' });
  const identity = { apikey: anon, authorization: auth };

  let who;
  try {
    who = await dbCall(DB_MS, `${supabaseUrl}/auth/v1/user`, { headers: identity });
  } catch {
    return json(502, { error: 'Could not check your sign-in. Try again.' });
  }
  // Only Supabase saying the token is no good means the session ended; its
  // being down or busy is not something signing in again would fix.
  if (who.status === 401 || who.status === 403) return json(401, { error: 'Your session ended. Sign in again.' });
  if (!who.ok) return json(502, { error: 'Could not check your sign-in. Try again.' });

  let body;
  try { body = await req.json(); } catch { return json(400, { error: 'Send JSON.' }); }
  // Two kinds of request: the conversation (messages), or outline mode, which
  // sends one assignment and gets back an outline (src/lib/outline.js). The
  // mode is one of these two words; its instructions live here, not in the request.
  const outline = body?.mode === 'outline';
  if (body?.mode !== undefined && !outline) return json(400, { error: 'Unknown mode.' });
  const problem = outline ? checkAssignment(body.assignment) : checkMessages(body?.messages);
  if (problem) return json(400, { error: problem });
  // The model here is never offered read_email when email is not allowed, so
  // a conversation that read email cannot have come from this server. Refused
  // before it is counted, and before anything in it reaches a model.
  if (!outline && !email && usesEmail(body.messages)) return json(403, { error: 'Reading email is not available with this site\'s assistant. Start a new chat.' });

  // A question starts from something the student typed (or an outline asked
  // for). The requests that follow while the model uses tools end with tool
  // results instead.
  const last = outline ? null : body.messages[body.messages.length - 1];
  const isStep = !outline && last.role === 'user' && Array.isArray(last.content) && last.content.length > 0 && last.content.every((b) => b.type === 'tool_result');

  const limit = Math.max(1, Number(process.env.AGENT_DAILY_LIMIT) || 60);
  const siteLimit = Math.max(1, Number(process.env.AGENT_DAILY_TOTAL) || 1500);
  let row;
  try {
    const bump = await dbCall(DB_MS, `${supabaseUrl}/rest/v1/rpc/bump_agent_usage`, {
      method: 'POST', headers: { ...identity, 'content-type': 'application/json' }, body: JSON.stringify({ is_step: isStep })
    });
    if (!bump.ok) return json(502, { error: 'Could not check your usage. Try again.' });
    row = Array.isArray(bump.data) ? bump.data[0] : bump.data;
  } catch {
    return json(502, { error: 'Could not check your usage. Try again.' });
  }
  // Whatever the database counted is given back when the request goes no
  // further: refused here, or failed upstream (refund, below). A refused
  // request moving the day's totals would let throwaway accounts push the
  // total over for everyone.
  const refund = () => (row?.ticket ? dbCall(REFUND_MS, `${supabaseUrl}/rest/v1/rpc/refund_agent_usage`, {
    method: 'POST', headers: { ...identity, 'content-type': 'application/json' }, body: JSON.stringify({ ticket_id: row.ticket })
  }).catch(() => {}) : Promise.resolve());
  const refuse = async (body) => { await refund(); return json(429, body); };

  const mine = Number(row?.mine), total = Number(row?.total);
  // No count, no request: a check that cannot be read is treated as failed,
  // and whatever it did count is given back.
  if (!Number.isFinite(mine) || !Number.isFinite(total)) { await refund(); return json(502, { error: 'Could not check your usage. Try again.' }); }
  // The lower of the database's limit for this kind of account and AGENT_DAILY_LIMIT.
  const cap = Math.min(limit, Number(row.cap) || limit);
  const remaining = Math.max(0, cap - mine);

  if (isStep) {
    // A question already under way may finish; steps beyond six for each
    // question asked today are refused (bump_agent_usage).
    if (row.steps_ok === false) return refuse({ error: 'That is the assistant\'s limit for today. Plain sentences still work.', limit: true });
  } else {
    if (mine > cap) return refuse({ error: `That is the assistant's limit for today${row.anon_account ? ' without an email account. Add an email for more' : ''}. It resets overnight, and plain sentences still work.`, limit: true });
    if (total > siteLimit) return refuse({ error: 'The assistant has reached its limit for today. Plain sentences still work.', limit: true });
    if (row.anon_account && Number(row.anon_total) > siteLimit * 0.3) return refuse({ error: 'The assistant is busy right now. Add an email to your account to keep using it, or try again later.' });
  }

  const ms = modelTime(deadline);
  const res = outline
    ? (provider === 'groq' ? await outlineGroq(keys.groq, body.assignment, ms)
      : provider === 'gemini' ? await outlineGemini(keys.gemini, body.assignment, ms) : await outlineClaude(keys.anthropic, body.assignment, ms))
    : provider === 'groq' ? await askGroq(keys.groq, body.messages, email, ms, isStep)
      : provider === 'gemini' ? await askGemini(keys.gemini, body.messages, email, ms, isStep) : await askClaude(keys.anthropic, body.messages, email, ms, isStep);
  if (!res.ok) { await refund(); return res; }
  res.headers.set('x-cadence-remaining', String(remaining));
  return res;
};

// "Busy" is worth telling apart from "broken", so the client can say which.
// The upstream error body is never passed on: it can describe the account.
const failed = (status) => {
  const busy = [429, 503, 529].includes(status);
  return json(busy ? 429 : 502, { error: busy ? 'The assistant is busy. Try again in a moment.' : 'The assistant had a problem. Try again.' });
};

/** One turn of the conversation with Claude, with the site's model, instructions and tools. */
async function askClaude(key, messages, email, ms = 9000, isStep = false) {
  // Gives up before Netlify's ten-second limit, like the other two: past it
  // the student gets the host's error page and the question is not given back.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  let upstream, text;
  try {
    upstream = await fetch(API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': API_VERSION, 'anthropic-beta': BETAS },
      body: JSON.stringify(requestBody(messages, { email })),
      signal: stop.signal
    });
    text = await upstream.text();
  } catch {
    return stop.signal.aborted
      ? json(504, { error: 'The assistant took too long to answer.' })
      : json(502, { error: 'The assistant could not be reached. Try again.' });
  } finally {
    clearTimeout(timer);
  }
  if (!upstream.ok) return failed(upstream.status);
  // Passed on as it came, but only when it is a reply the browser can use.
  let reply = null;
  try { reply = JSON.parse(text); } catch { /* not JSON: a failure */ }
  if (!reply || !Array.isArray(reply.content) || unusable(reply, isStep)) return failed(502);
  return new Response(text, { status: 200, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

/** One turn of the conversation with Gemini, translated to and from the
    conversation's own shape (src/lib/gemini.js), giving up before Netlify's
    ten-second limit. */
async function askGemini(key, messages, email, ms = 9000, isStep = false) {
  const wanted = String(process.env.GEMINI_MODEL || '').trim();
  const model = /^gemini-[a-z0-9.-]+$/.test(wanted) ? wanted : GEMINI_MODEL;
  // Netlify stops a free-plan function after 10 seconds and sends the browser
  // a page of HTML. Giving up just before that sends a reason instead. The
  // limit holds until the answer has been read, not only until it starts.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  let upstream, data;
  try {
    // The key goes in a header, not the address, so it never appears in a log of URLs.
    upstream = await fetch(geminiUrl(model), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(geminiRequest(messages, model, { email })),
      signal: stop.signal
    });
    data = upstream.ok ? await upstream.json().catch(() => (stop.signal.aborted ? Promise.reject(new Error('timed out')) : null)) : null;
  } catch {
    return stop.signal.aborted
      ? json(504, { error: 'The assistant took too long to answer.' })
      : json(502, { error: 'The assistant could not be reached. Try again.' });
  } finally {
    clearTimeout(timer);
  }
  if (!upstream.ok) return failed(upstream.status);
  const reply = fromGemini(data);
  if (reply.stop_reason === 'error' || unusable(reply, isStep)) return failed(502);
  return json(200, reply);
}

/** The Groq model: GROQ_MODEL when it looks like a model id, else the default in lib/groq.js. */
const groqModel = () => {
  const wanted = String(process.env.GROQ_MODEL || '').trim();
  return /^[a-z0-9][a-z0-9._/-]{0,100}$/i.test(wanted) ? wanted : GROQ_MODEL;
};

/**
 * One request to Groq, giving up before Netlify's ten-second limit. A reply
 * whose tool call the model wrote badly (Groq's "tool_use_failed") is asked
 * for once more while there is time. A request bigger than the plan's tokens
 * per minute (413) is refused by Groq every time, however long anyone waits:
 * on Groq's free plan that is every question (its cap is 8,000 tokens and a
 * question is more), so it is reported as unavailable, not busy.
 */
async function groqCall(key, body, ms = 9000) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  const started = Date.now();
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      let upstream;
      try {
        // The key goes in a header, never in the address, so it is never in a log of URLs.
        upstream = await fetch(GROQ_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify(body),
          signal: stop.signal
        });
      } catch {
        return { error: stop.signal.aborted
          ? json(504, { error: 'The assistant took too long to answer.' })
          : json(502, { error: 'The assistant could not be reached. Try again.' }) };
      }
      if (upstream.ok) {
        const data = await upstream.json().catch(() => null);
        if (stop.signal.aborted) return { error: json(504, { error: 'The assistant took too long to answer.' }) };
        return { data };
      }
      const info = await upstream.json().catch(() => null);
      const code = String(info?.error?.code || ''), message = String(info?.error?.message || '');
      if (upstream.status === 400 && code === 'tool_use_failed' && attempt === 0 && Date.now() - started < ms / 2) continue;
      if (upstream.status === 413 || /request too large|reduce your message size/i.test(message)) {
        return { error: json(503, { error: 'The assistant cannot answer on this site right now.' }) };
      }
      return { error: failed(upstream.status) };
    }
    return { error: failed(502) };
  } finally {
    clearTimeout(timer);
  }
}

/** One turn of the conversation with Groq, translated both ways by lib/groq.js. */
async function askGroq(key, messages, email, ms = 9000, isStep = false) {
  const { data, error } = await groqCall(key, groqRequest(messages, groqModel(), { email }), ms);
  if (error) return error;
  const reply = fromGroq(data);
  if (reply.stop_reason === 'error' || unusable(reply, isStep)) return failed(502);
  return json(200, reply);
}

// ------------------------------------------------------------ outline mode

/** The outline as Cadence sends it on: cut to size here, whatever the model wrote. */
const outlineReply = (raw) => {
  const out = sanitizeOutline(raw);
  return out ? json(200, { outline: out }) : failed(502);
};

/** An outline for one assignment from Gemini, cut to size and checked (src/lib/outline.js). */
async function outlineGemini(key, assignment, ms = 9000) {
  const wanted = String(process.env.GEMINI_MODEL || '').trim();
  const model = /^gemini-[a-z0-9.-]+$/.test(wanted) ? wanted : GEMINI_MODEL;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  let upstream, data;
  try {
    upstream = await fetch(geminiUrl(model), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: OUTLINE_SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: outlinePrompt(assignment) }] }],
        generationConfig: {
          maxOutputTokens: 1500,
          responseMimeType: 'application/json',
          responseSchema: GEMINI_OUTLINE_SCHEMA,
          thinkingConfig: { thinkingLevel: thinkingFor(model) }
        }
      }),
      signal: stop.signal
    });
    data = upstream.ok ? await upstream.json().catch(() => (stop.signal.aborted ? Promise.reject(new Error('timed out')) : null)) : null;
  } catch {
    return stop.signal.aborted ? json(504, { error: 'The assistant took too long to answer.' }) : json(502, { error: 'The assistant could not be reached. Try again.' });
  } finally {
    clearTimeout(timer);
  }
  if (!upstream.ok) return failed(upstream.status);
  const text = (data?.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON: refused below */ }
  return outlineReply(parsed);
}

/** An outline for one assignment from Groq, cut to size and checked (src/lib/outline.js).
    The model is made to answer with the outline tool, and only that. */
async function outlineGroq(key, assignment, ms = 9000) {
  const { data, error } = await groqCall(key, {
    model: groqModel(),
    messages: [
      { role: 'system', content: `${OUTLINE_SYSTEM}\n\nAlways answer by calling the outline tool, once.` },
      { role: 'user', content: outlinePrompt(assignment) }
    ],
    tools: [{ type: 'function', function: { name: OUTLINE_TOOL.name, description: OUTLINE_TOOL.description, parameters: OUTLINE_TOOL.input_schema } }],
    tool_choice: { type: 'function', function: { name: OUTLINE_TOOL.name } },
    parallel_tool_calls: false,
    temperature: 0.2,
    max_completion_tokens: 1500,
    ...reasoningFor(groqModel())
  }, ms);
  if (error) return error;
  const call = fromGroq(data).content.find((b) => b.type === 'tool_use' && b.name === OUTLINE_TOOL.name);
  return outlineReply(call?.input);
}

/** An outline for one assignment from Claude, cut to size and checked (src/lib/outline.js). */
async function outlineClaude(key, assignment, ms = 9000) {
  // This model does not take a forced tool choice, so it is told to answer
  // with the tool and anything else comes back as no outline (refunded).
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ms);
  let upstream, data;
  try {
    upstream = await fetch(API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': API_VERSION },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 8000,
        system: `${OUTLINE_SYSTEM}\n\nAlways answer by calling the outline tool, once.`,
        tools: [OUTLINE_TOOL],
        tool_choice: { type: 'auto' },
        output_config: { effort: 'low' },
        messages: [{ role: 'user', content: outlinePrompt(assignment) }]
      }),
      signal: stop.signal
    });
    data = upstream.ok ? await upstream.json().catch(() => (stop.signal.aborted ? Promise.reject(new Error('timed out')) : null)) : null;
  } catch {
    return stop.signal.aborted ? json(504, { error: 'The assistant took too long to answer.' }) : json(502, { error: 'The assistant could not be reached. Try again.' });
  } finally {
    clearTimeout(timer);
  }
  if (!upstream.ok) return failed(upstream.status);
  const call = (data?.content || []).find((b) => b.type === 'tool_use' && b.name === OUTLINE_TOOL.name);
  return outlineReply(call?.input);
}

export const config = { path: '/api/agent' };
