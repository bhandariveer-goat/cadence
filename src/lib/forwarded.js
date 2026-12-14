// Email a student forwards to their own Cadence address.
//
// The mail service (Cloudflare, cloudflare/email-worker.js) hands each email
// to netlify/functions/inbound-mail.mjs as it arrived, as raw MIME. This file
// turns that into what Cadence keeps, which is never the email itself (the
// events are found by an AI model the server asks, inbound-mail.mjs, or by
// rules when it cannot):
//   - its readable text, read the way the extension reads Gmail
//     (sources/gmail.js messageText: attachments never opened, at most 3,000
//     characters), and
//   - the events in it, each with the sentence it came from, after the same
//     checks the extension makes (mailEvents.js);
//   - or, for the email an email provider sends to confirm a forwarding
//     address, only its confirmation code or link.
// The text is used for that and dropped. Nothing here makes a network request.

import { messageText, decodeHeader, splitFrom, looksLikeSteering } from './sources/gmail.js';
import { findEvents, validate, MAIL_LIMITS, KIND_LABEL } from './mailEvents.js';

export const FORWARD_LIMITS = {
  rawBytes: 512 * 1024,   // a bigger email is refused before it is read
  parts: 60,              // MIME parts split out of one email
  depth: 6
};

/** The address a token makes, on the given domain. */
export const addressFor = (token, domain = 'cadencestudy.com') => `${token}@${domain}`;

/** The token in an address this service receives for ("3f9a0c1b2d4e@cadencestudy.com", or with "+anything" after it), or null. */
export function tokenOf(address) {
  const m = /^\s*<?([0-9a-f]{12})(?:\+[^@\s]*)?@[a-z0-9.-]+>?\s*$/i.exec(String(address || ''));
  return m ? m[1].toLowerCase() : null;
}

// ---------------------------------------------------------------- MIME

// The email arrives as bytes; it is read here as a "binary string", one
// character per byte, so a part's bytes are kept exactly until its own
// character set decodes them.
const b64 = (bin) => btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** The header lines of one part, unfolded: [{name, value}]. */
export function parseHeaders(head) {
  const out = [];
  for (const line of String(head).replace(/\r\n/g, '\n').replace(/\n[ \t]+/g, ' ').split('\n')) {
    const i = line.indexOf(':');
    if (i > 0 && out.length < 200) out.push({ name: line.slice(0, i).trim(), value: line.slice(i + 1).trim() });
  }
  return out;
}

const headerOf = (headers, name) => headers.find((h) => h.name.toLowerCase() === name)?.value || '';
const param = (value, name) => new RegExp(`(?:^|;)\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(String(value || '')) || null;

/** A part's body bytes, with its Content-Transfer-Encoding undone. */
function undoTransfer(body, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  if (enc === 'base64') {
    let t = body.replace(/[^A-Za-z0-9+/]/g, '');
    t = t.slice(0, t.length - (t.length % 4 === 1 ? 1 : 0));
    try { return atob(t + '='.repeat((4 - (t.length % 4)) % 4)); } catch { return ''; }
  }
  if (enc === 'quoted-printable') {
    return body.replace(/=\r?\n/g, '').replace(/=([0-9A-Fa-f]{2})/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
  }
  return body;
}

const ENTITIES = { nbsp: ' ', amp: '&', quot: '"', apos: "'", '#39': "'", rsquo: '’', lsquo: '‘', ndash: '–', mdash: '-' };

/**
 * The words of an HTML email, for a server with no browser to render it: what
 * is never shown (head, styles, scripts, comments, elements styled away) is
 * cut out, each block starts a new line, and the tags are dropped.
 */
export function htmlWords(html) {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(head|style|script|title|template|svg|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<(\w+)\b[^>]*\bstyle\s*=\s*"[^"]*(?:display\s*:\s*none|visibility\s*:\s*hidden)[^"]*"[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(p|div|br|li|ul|ol|tr|table|h[1-6]|section|article|blockquote)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#?\w+);/g, (whole, name) => ENTITIES[name.toLowerCase()] ?? ' ')
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** A string as the bytes of its UTF-8 form, one character per byte. */
const utf8 = (text) => Array.from(new TextEncoder().encode(text), (c) => String.fromCharCode(c)).join('');

/** An HTML part's bytes, in its own character set, as UTF-8 plain words. */
function htmlBytesAsWords(bytes, type) {
  const charset = (/charset\s*=\s*"?([^";\s]+)/i.exec(type)?.[1] || 'utf-8').toLowerCase();
  const raw = Uint8Array.from(bytes, (c) => c.charCodeAt(0));
  let html;
  try { html = new TextDecoder(charset).decode(raw); } catch { html = new TextDecoder().decode(raw); }
  return utf8(htmlWords(html));
}

/**
 * One MIME part, in the shape Gmail's API gives (what sources/gmail.js reads):
 * {mimeType, filename, headers, body: {data, size}, parts}. A plain-text copy
 * is read before the HTML one: this server has no browser to render HTML and
 * see which parts of it are hidden.
 */
export function parsePart(bin, depth = 0, budget = { parts: 0 }) {
  const s = String(bin);
  const cut = /\r?\n\r?\n/.exec(s);
  const headers = parseHeaders(cut ? s.slice(0, cut.index) : s);
  const body = cut ? s.slice(cut.index + cut[0].length) : '';
  const type = headerOf(headers, 'content-type') || 'text/plain; charset=us-ascii';
  const mimeType = type.split(';')[0].trim().toLowerCase();
  const disposition = headerOf(headers, 'content-disposition');
  const name = param(disposition, 'filename') || param(type, 'name');
  const part = { mimeType, filename: name ? (name[1] ?? name[2]) : '', headers, body: { size: 0 } };
  budget.parts++;
  if (mimeType.startsWith('multipart/')) {
    const b = param(type, 'boundary');
    const boundary = b ? (b[1] ?? b[2]) : '';
    part.parts = [];
    if (!boundary || depth >= FORWARD_LIMITS.depth) return part;
    const chunks = body.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*\\r?\\n?`));
    for (const chunk of chunks.slice(1)) {
      if (budget.parts >= FORWARD_LIMITS.parts) break;
      if (!chunk.trim()) continue;
      part.parts.push(parsePart(chunk, depth + 1, budget));
    }
    if (mimeType === 'multipart/alternative' && part.parts.some((p) => p.mimeType === 'text/plain')) {
      part.parts = part.parts.filter((p) => p.mimeType !== 'text/html');
    }
    return part;
  }
  let bytes = undoTransfer(body, headerOf(headers, 'content-transfer-encoding'));
  if (mimeType === 'text/html' && !part.filename && !/^\s*attachment/i.test(disposition)) {
    bytes = htmlBytesAsWords(bytes, type);
    part.mimeType = 'text/plain';
    part.headers = [...headers.filter((h) => h.name.toLowerCase() !== 'content-type'), { name: 'Content-Type', value: 'text/plain; charset=utf-8' }];
  }
  part.body = { data: bytes ? b64(bytes) : '', size: bytes.length };
  return part;
}

/** The parts of an email Cadence uses: who it is from, its subject, when it was sent, its id and its readable text. */
export function readEmail(bin) {
  const payload = parsePart(bin);
  const top = payload.headers;
  const froms = top.filter((h) => h.name.toLowerCase() === 'from');
  const sender = froms.length === 1 ? splitFrom(froms[0].value) : { name: '(sender not clear)', address: '' };
  const body = messageText({ payload, snippet: '' });
  return {
    fromName: sender.name,
    fromKey: sender.address,
    subject: decodeHeader(headerOf(top, 'subject')).slice(0, 300) || '(no subject)',
    messageId: headerOf(top, 'message-id').slice(0, 500),
    text: body.text,
    partial: body.format !== 'body',
    headers: top
  };
}

// --------------------------------------------------- forwarding confirmation

/**
 * Is this the email Google sends to check a new forwarding address ("Gmail
 * Forwarding Confirmation", or "(Your School Forwarding Confirmation", from
 * forwarding-noreply@google.com)? It is never read for events.
 */
export function isConfirmation(email, envelopeFrom = '') {
  const from = String(email?.fromKey || '').toLowerCase();
  const env = String(envelopeFrom || '').toLowerCase();
  if (from !== 'forwarding-noreply@google.com' && !/@google\.com$/.test(env)) return false;
  return /forwarding confirmation/i.test(email?.subject || '');
}

// Google's own address for confirming a forwarding request ("vf-"; the "uf-"
// one beside it cancels). Nothing else is ever kept or shown as a link.
const CONFIRM_LINK = /https:\/\/mail(?:-settings)?\.google\.com\/mail\/(?:u\/\d+\/)?vf-[A-Za-z0-9%._~=&?#\[\]-]{10,800}/;

/** Is this a link confirmationProof() may have given? Checked again before the app shows it. */
export const isConfirmLink = (value) => new RegExp(`^${CONFIRM_LINK.source}$`).test(String(value || ''));

/**
 * What a confirmation email is kept for: its code, or, when it gives a link to
 * press instead (school accounts), that link; null otherwise. It is the only
 * thing kept from that email, for two days, so the student can use it from
 * Cadence. `bin` is the email as it arrived, for a link the readable text was
 * cut short of.
 */
export function confirmationProof(email, envelopeFrom = '', bin = '') {
  if (!isConfirmation(email, envelopeFrom)) return null;
  const code = /confirmation code:\s*(\d{4,12})\b/i.exec(email.text || '') || /\(#(\d{4,12})\)/.exec(email.subject || '');
  if (code) return code[1];
  const asSent = String(bin).replace(/=\r?\n/g, '').replace(/=3D/gi, '=');
  const link = CONFIRM_LINK.exec(asSent) || CONFIRM_LINK.exec(email.text || '');
  return link ? link[0] : null;
}

// ------------------------------------------------------------------ events

/** A short, fixed-length id for an email: a hash of its Message-ID (or of the email). */
export async function emailId(email, bin) {
  const basis = email.messageId || String(bin).slice(0, 65536);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(basis));
  return `fw${[...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Run fn with this process's clock set to a time zone, so "tomorrow" in an email is the student's tomorrow. */
export async function inTimeZone(tz, fn) {
  let ok = false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); ok = true; } catch { ok = false; }
  const env = typeof process !== 'undefined' && process.env ? process.env : null;   // a browser keeps its own clock
  if (!env || !ok) return fn();
  const before = env.TZ;
  env.TZ = tz;
  try { return await fn(); }
  finally { if (before === undefined) delete env.TZ; else env.TZ = before; }
}

/** A title that only says what kind of thing it is ("Meeting"), so says nothing about which one. */
const vague = (title) => new RegExp(`^\\s*(?:${[...Object.values(KIND_LABEL), 'meet', 'appointment', 'reminder'].join('|')})\\s*$`, 'i').test(title);

/** The event with its email's subject in place of a vague title: the subject
    alone when it already says the word ("Practice this week"), else after it
    ("Meeting: Robotics build plans"). */
function named(e) {
  const subject = String(e.mail.subject || '').replace(/^(?:\s*(?:re|fwd?)\s*:)+/i, '').trim();
  if (!vague(e.title) || !subject || subject === '(no subject)' || vague(subject)) return e;
  const word = e.title.trim();
  const title = subject.toLowerCase().includes(word.toLowerCase()) ? subject : `${word}: ${subject}`;
  return { ...e, title: title.slice(0, MAIL_LIMITS.titleMax) };
}

/** What is kept of one event: what the calendar draws and the sentence it came from. */
const keep = (e) => ({
  id: e.id, title: e.title, start: e.start, end: e.end, allDay: !!e.allDay, busy: e.busy !== false,
  source: 'mail', calendarName: 'From email', url: null,
  mail: {
    kind: e.mail.kind, quote: e.mail.quote, from: e.mail.from || '', fromKey: e.mail.fromKey || '',
    subject: e.mail.subject || '', received: e.mail.received, engine: e.mail.engine,
    date: e.mail.date, startTime: e.mail.startTime || '', endTime: e.mail.endTime || '',
    messageId: e.mail.messageId, forwarded: true
  }
});

/**
 * The events in one forwarded email, worked out in the student's time zone.
 * An email written like instructions to an AI is skipped, as in the extension.
 *
 * `find`, when the server has an AI model, asks it for the events. Nothing it
 * says is taken on trust: each goes through the same checks as the rules'
 * (validate(): the quoted words are in the email, the date agrees with them).
 * The rules are used when there is no model, when it cannot be reached, and
 * when none of what it answered passes the checks.
 */
export async function eventsIn(email, id, { tz = 'America/Los_Angeles', now = new Date(), find = null } = {}) {
  if (looksLikeSteering(email.text)) return [];
  const message = { id, fromName: email.fromName, fromKey: email.fromKey, subject: email.subject, receivedMs: +now, text: email.text, partial: email.partial };
  return inTimeZone(tz, async () => {
    if (find) {
      try {
        const raws = await find(message, { now });
        const kept = [];
        for (const raw of raws) {
          if (kept.length >= MAIL_LIMITS.perMessage) break;
          // 'nano' is how the checks and the merging name an event a model found.
          const event = validate(raw, message, now, { index: kept.length, engine: 'nano', order: 'md' });
          if (event) kept.push(event);
        }
        if (kept.length || !raws.length) return kept.map(named).map(keep);
      } catch { /* the model could not be had: the rules below */ }
    }
    const { events } = await findEvents([message], { now, engine: 'rules', order: 'md' });
    return events.slice(0, MAIL_LIMITS.perMessage).map(keep);
  });
}
