// POST /api/canvas-feed   { "url": "https://school.instructure.com/feeds/calendars/user_….ics" }
//
// Browsers do not let a website read another site's files, so the website
// cannot fetch a student's Canvas calendar feed itself (the Chrome extension
// can, and does not use this for Canvas). This function fetches it and hands
// the calendar straight back. It keeps nothing: not the link, not the
// calendar. It also fetches the read-only calendar links of Google Calendar
// (the "secret address in iCal format"), Outlook (a published calendar's ICS
// link) and Apple iCloud (a public calendar's link), for the website and the
// extension alike.
//
// So that it is not an open relay for the internet, a request is accepted only
//   1. with a Supabase session that Supabase confirms (an email account, or the
//      hidden anonymous account a name-only student gets), and
//   2. for an https address whose path is a Canvas calendar feed
//      (/feeds/calendars/<name>.ics) on a named host, never a bare IP
//      address or localhost, or one of these exact calendar addresses:
//        Google   calendar.google.com/calendar/ical/<calendar>/private-<key>/basic.ics
//        Outlook  outlook.office365.com, outlook.office.com or outlook.live.com
//                 /owa/calendar/<id>/<key>[/cid-<id>]/calendar.ics (or reachcalendar.ics)
//        iCloud   p<n>-caldav.icloud.com or p<n>-calendars.icloud.com /published/<n>/<key>
//      Redirects are followed only to addresses that pass the same test.
//   3. when the host's name, looked up in DNS, points only to addresses on the
//      public internet. A name anyone can register can point at 127.0.0.1 or
//      at the cloud's own network (169.254.169.254), and checking the name's
//      spelling cannot see that. The lookup is repeated for every redirect.
//      What is left (a name that changes its answer between this lookup and
//      the fetch's own) cannot reach anything inside: the fetch is https and
//      checks the certificate, which a server inside would not hold for the
//      attacker's name.
// What comes back must be a calendar, and at most 5 MB.
//
// A Google, Outlook or iCloud link holds every event the calendar has ever
// had, so one a few years old can run to tens of megabytes. For those links
// this passes on only what the app reads (src/lib/calendar.js readICS, through
// sources.js fetchLinkFeed): events that are not over yet, and of each event
// only its times, title, repeats and free-or-busy. The rest is dropped as it
// is read, never held: past events, descriptions, guests, locations and
// reminders. A Canvas feed is passed on whole, since past assignments still
// matter there (work that is late).
//
// Environment variables (Netlify > Project configuration > Environment
// variables): SUPABASE_URL and SUPABASE_KEY, the same two the assistant uses.

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-max-age': '86400'
};
// A JSON reply that is never cached; the largest feed it will pass on (5 MB);
// and the Outlook addresses a published calendar can come from.
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });
const MAX_BYTES = 5 * 1024 * 1024;
// The most this reads of a Google, Outlook or iCloud link, most of which it
// then drops (calendarTrimmer below).
const MAX_LINK_BYTES = 50 * 1024 * 1024;
const OUTLOOK_HOSTS = new Set(['outlook.office365.com', 'outlook.office.com', 'outlook.live.com']);

/** The feed address, cleaned up, or null when it is not one this will fetch. */
export function feedAddress(raw) {
  let u;
  try { u = new URL(String(raw || '').trim().replace(/^webcal:/i, 'https:')); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const host = u.hostname.toLowerCase();
  // A name ending in a dot ("localhost.") is the same name to DNS, and would
  // otherwise get past every check below.
  if (host.endsWith('.')) return null;
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (/^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return null;   // no bare IP addresses
  const canvas = /^\/feeds\/calendars\/[A-Za-z0-9_.-]+\.ics$/.test(u.pathname);
  const googleCal = host === 'calendar.google.com' && /^\/calendar\/ical\/[A-Za-z0-9%._@+-]+\/(private-[a-z0-9]+|public)\/basic\.ics$/.test(u.pathname);
  const outlook = OUTLOOK_HOSTS.has(host) && /^\/owa\/calendar\/[A-Za-z0-9%._@+-]+\/[A-Za-z0-9%._+-]+(\/cid-[A-Za-z0-9]+)?\/(reach)?calendar\.ics$/.test(u.pathname);
  const icloud = /^p\d{1,3}-(caldav|calendars)\.icloud\.com$/.test(host) && /^\/published\/\d{1,2}\/[A-Za-z0-9_-]{16,}$/.test(u.pathname);
  if (!canvas && !googleCal && !outlook && !icloud) return null;
  return u.href;
}

/** Is this address a Canvas calendar feed (rather than a Google, Outlook or iCloud link)? */
const isCanvasFeed = (href) => /^\/feeds\/calendars\/[A-Za-z0-9_.-]+\.ics$/.test(new URL(href).pathname);

// The lines of an event the app reads from a calendar link (calendar.js
// readICS; sources.js fetchLinkFeed then empties the description and link).
const EVENT_KEEPS = new Set(['UID', 'DTSTART', 'DTEND', 'DURATION', 'SUMMARY', 'RRULE', 'RDATE', 'EXDATE', 'RECURRENCE-ID', 'STATUS', 'TRANSP', 'X-MICROSOFT-CDO-BUSYSTATUS']);
// The app keeps events from yesterday on; this keeps three days back, so a
// time zone or a clock that is a little off never loses one.
const KEEP_DAYS = 3;

const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, '');
/** The date (YYYYMMDD) a line like DTSTART;TZID=…:20260105T090000 gives, or null. */
const dateOf = (line) => (line ? (String(line).match(/:(\d{8})(?:T\d{4,6}Z?)?\s*$/) || [])[1] || null : null);

/** Is an event still worth sending: not over before `cutoff` (YYYYMMDD)?
    Anything this cannot read the dates of is kept. */
export function eventCounts(props, cutoff) {
  if (props.RDATE) return true;
  if (props.RRULE) {
    const until = String(props.RRULE).match(/UNTIL=(\d{8})/i);
    return !until || until[1] >= cutoff;
  }
  const start = dateOf(props.DTSTART);
  if (!start) return true;
  let last = dateOf(props.DTEND) || start;
  if (!props.DTEND && props.DURATION) {
    const m = String(props.DURATION).match(/P(?:(\d+)W)?(?:(\d+)D)?/i) || [];
    const days = 7 * (+m[1] || 0) + (+m[2] || 0) + 1;
    last = ymd(new Date(Date.UTC(+start.slice(0, 4), +start.slice(4, 6) - 1, +start.slice(6, 8) + days)));
  }
  // A changed single time of a repeating event: kept while either its new
  // time or the time it replaces is still to come, since the app needs it to
  // leave that time out of the repeats.
  const was = dateOf(props['RECURRENCE-ID']);
  return last >= cutoff || (was != null && was >= cutoff);
}

/**
 * Reads a calendar a piece at a time and keeps only what the app needs from
 * a calendar link (see the top of this file). add(text) takes the next piece,
 * size is how much is kept so far, and end() gives back the calendar.
 */
export function calendarTrimmer(now = new Date()) {
  const cutoff = ymd(new Date(+now - KEEP_DAYS * 24 * 3600e3));
  const kept = [];
  let size = 0, rest = '', line = null, event = null;
  const keep = (l) => { kept.push(l); size += l.length + 2; };
  // One whole (unfolded) line: outside an event it is kept as it is; inside
  // one, only the lines the app reads, and nothing from a part nested in it
  // (a reminder); at the end the event is kept if it is not over.
  const take = (l) => {
    if (!event) {
      if (/^BEGIN:VEVENT\s*$/i.test(l)) event = { lines: [l], props: {}, depth: 0 };
      else keep(l);
      return;
    }
    if (/^END:VEVENT\s*$/i.test(l)) {
      if (eventCounts(event.props, cutoff)) { event.lines.forEach(keep); keep(l); }
      event = null;
      return;
    }
    if (/^BEGIN:/i.test(l)) { event.depth++; return; }
    if (/^END:/i.test(l)) { event.depth = Math.max(0, event.depth - 1); return; }
    if (event.depth) return;
    const name = (l.match(/^[A-Za-z0-9-]+/) || [''])[0].toUpperCase();
    if (!EVENT_KEEPS.has(name)) return;
    event.lines.push(l);
    if (!(name in event.props)) event.props[name] = l;
  };
  // Lines arrive folded (a long line goes on in lines that start with a space
  // or a tab); each is joined up before it is looked at.
  const physical = (p) => {
    if (line !== null && (p[0] === ' ' || p[0] === '\t')) { line += p.slice(1); return; }
    if (line !== null) take(line);
    line = p;
  };
  return {
    get size() { return size; },
    add(text) {
      const parts = (rest + text).split(/\r?\n/);
      rest = parts.pop();
      for (const p of parts) physical(p);
    },
    end() {
      if (rest) physical(rest);
      rest = '';
      if (line !== null) take(line);
      line = null;
      return kept.length ? `${kept.join('\r\n')}\r\n` : '';
    }
  };
}

/** The four numbers of an IPv4 address, or null when it is not one. */
function ipv4(text) {
  const m = String(text).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const n = m.slice(1).map(Number);
  return n.every((x) => x <= 255) ? n : null;
}

/** Is this IPv4 address (four numbers) one anyone on the internet can reach?
    No: this machine, private networks, the cloud's own (169.254), shared
    carrier space, documentation and test ranges, multicast and reserved. */
function publicV4([a, b, c]) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;            // "this network", private, loopback, multicast and reserved
  if (a === 100 && b >= 64 && b <= 127) return false;                         // shared carrier space
  if (a === 169 && b === 254) return false;                                   // link-local, where cloud metadata lives
  if (a === 172 && b >= 16 && b <= 31) return false;                          // private
  if (a === 192 && b === 168) return false;                                   // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;             // protocol assignments, documentation
  if (a === 198 && (b === 18 || b === 19)) return false;                      // benchmarking
  if (a === 198 && b === 51 && c === 100) return false;                       // documentation
  if (a === 203 && b === 0 && c === 113) return false;                        // documentation
  return true;
}

/** The eight 16-bit groups of an IPv6 address, or null when it is not one.
    A trailing IPv4 part (::ffff:127.0.0.1) becomes the last two groups. */
function ipv6(text) {
  let s = String(text).toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const tail = s.match(/^(.*:)(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (tail) {
    const v4 = ipv4(tail[2]);
    if (!v4) return null;
    s = `${tail[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  if (!/^[0-9a-f:]+$/.test(s) || (s.match(/::/g) || []).length > 1) return null;
  const [head, rest] = s.includes('::') ? s.split('::') : [s, null];
  const part = (x) => (x ? x.split(':') : []);
  const left = part(head), right = part(rest);
  if ([...left, ...right].some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const missing = 8 - left.length - right.length;
  if (rest === null ? missing !== 0 : missing < 1) return null;
  return [...left, ...Array(rest === null ? 0 : missing).fill('0'), ...right].map((g) => parseInt(g, 16));
}

/**
 * Is `ip` an address on the public internet? Anything that is not plainly a
 * public IPv4 address or a global IPv6 one is refused, including IPv6 forms
 * that carry an IPv4 address inside them (::ffff:10.0.0.1, 64:ff9b::/96,
 * 2002::/16), which are judged by that IPv4 address.
 */
export function isPublicAddress(ip) {
  const v4 = ipv4(ip);
  if (v4) return publicV4(v4);
  const g = ipv6(ip);
  if (!g) return false;
  const embedded = (hi, lo) => publicV4([g[hi] >> 8, g[hi] & 255, g[lo] >> 8, g[lo] & 255]);
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return g[5] === 0xffff ? embedded(6, 7) : false;                          // IPv4-mapped is judged as IPv4; ::, ::1 and the old IPv4-compatible form are not public
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return g.slice(2, 6).every((x) => x === 0) ? embedded(6, 7) : false; // NAT64
  if (g[0] === 0x2002) return publicV4([g[1] >> 8, g[1] & 255, g[2] >> 8, g[2] & 255]); // 6to4
  if ((g[0] & 0xe000) !== 0x2000) return false;                               // only 2000::/3 is global unicast
  if (g[0] === 0x2001 && (g[1] < 0x200 || g[1] === 0xdb8)) return false;      // protocol assignments (Teredo among them), documentation
  return true;
}

// How a host's name is looked up. On Netlify, functions run on Node and this
// asks its resolver, the same one the fetch below uses. Tests put a stand-in here.
export const dns = {
  resolve: async (host) => {
    const { promises } = await import('node:dns');
    return promises.lookup(host, { all: true, verbatim: true });
  }
};

/** 'public' when every address `host` resolves to is on the public internet,
    'private' when any is not, 'unknown' when the name cannot be looked up. */
export async function hostReach(host) {
  let found;
  try { found = await dns.resolve(host); } catch { return 'unknown'; }
  const list = (Array.isArray(found) ? found : [found]).map((a) => (typeof a === 'string' ? a : a?.address));
  if (!list.length) return 'unknown';
  return list.every((a) => isPublicAddress(a)) ? 'public' : 'private';
}

/** Who a checked address belongs to, for messages. */
export function sourceName(address) {
  const host = new URL(address).hostname;
  if (host === 'calendar.google.com') return 'Google Calendar';
  if (OUTLOOK_HOSTS.has(host)) return 'Outlook';
  if (host.endsWith('.icloud.com')) return 'iCloud';
  return 'Canvas';
}

export default async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json(405, { error: 'Use POST.' });

  const supabaseUrl = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !key) return json(503, { error: 'Canvas syncing is not set up on this site yet.' });

  const auth = req.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+/.test(auth)) return json(401, { error: 'Open Cadence again to sync Canvas.' });
  try {
    const who = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: { apikey: key, authorization: auth } });
    if (!who.ok) return json(401, { error: 'Open Cadence again to sync Canvas.' });
  } catch {
    return json(502, { error: 'Could not reach Canvas syncing. Try again.' });
  }

  let body;
  try { body = await req.json(); } catch { return json(400, { error: 'Send JSON.' }); }
  let address = feedAddress(body?.url);
  if (!address) return json(400, { error: "That isn't a calendar link Cadence can use. A Canvas feed contains /feeds/calendars/; a Google one is the secret address in iCal format; an Outlook one is a published calendar's ICS link; an iCloud one is a public calendar's link." });

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 8000);
  // The 8 seconds cover the name lookups too, which cannot be called off
  // themselves: this gives up waiting for one when the time is out.
  const outOfTime = new Promise((_, fail) => stop.signal.addEventListener('abort', () => fail(new Error('timed out')), { once: true }));
  outOfTime.catch(() => {});
  try {
    let res;
    for (let hops = 0; ; hops++) {
      // Where the name really points, looked up before every request. The
      // reply never says which address it was: that is the server's business.
      const reach = await Promise.race([hostReach(new URL(address).hostname), outOfTime]);
      if (reach === 'unknown') return json(502, { error: 'Could not reach the calendar. Try again.' });
      if (reach !== 'public') {
        return hops ? json(502, { error: `${sourceName(address)} sent the calendar somewhere Cadence will not follow.` })
          : json(400, { error: "That link doesn't point to a calendar on the public internet, so Cadence can't use it." });
      }
      res = await fetch(address, { redirect: 'manual', signal: stop.signal, headers: { accept: 'text/calendar' } });
      if (![301, 302, 303, 307, 308].includes(res.status)) break;
      const next = feedAddress(new URL(res.headers.get('location') || '', address).href);
      if (!next || hops >= 3) return json(502, { error: `${sourceName(address)} sent the calendar somewhere Cadence will not follow.` });
      address = next;
    }
    const from = sourceName(address);
    if (res.status === 404 || res.status === 401 || res.status === 403) return json(404, { error: `${from} did not recognise that link. Copy it again from ${from}.` });
    if (!res.ok) return json(502, { error: `${from} answered ${res.status}. Try again later.` });
    // A Canvas feed is passed on whole; a calendar link only in part (above).
    const trim = isCanvasFeed(address) ? null : calendarTrimmer();
    const limit = trim ? MAX_LINK_BYTES : MAX_BYTES;
    const tooLarge = () => json(502, { error: trim ? 'That calendar is too large to sync, even leaving out the events that are over.' : 'That calendar is too large to sync.' });
    if (Number(res.headers.get('content-length') || 0) > limit) return tooLarge();
    // Read a piece at a time and stop past the limit: an answer that does not
    // say its size could otherwise go on until this function runs out of memory.
    let text = '', size = 0;
    if (res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) { reader.cancel().catch(() => {}); return tooLarge(); }
        const piece = decoder.decode(value, { stream: true });
        if (!trim) { text += piece; continue; }
        trim.add(piece);
        if (trim.size > MAX_BYTES) { reader.cancel().catch(() => {}); return tooLarge(); }
      }
      if (trim) { trim.add(decoder.decode()); text = trim.end(); } else text += decoder.decode();
      if (text.length > MAX_BYTES) return tooLarge();
    }
    if (!text.includes('BEGIN:VCALENDAR')) return json(502, { error: "That link didn't return a calendar." });
    return new Response(text, { status: 200, headers: { ...CORS, 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store' } });
  } catch {
    return stop.signal.aborted ? json(504, { error: 'The calendar took too long to answer. Try again.' }) : json(502, { error: 'Could not reach the calendar. Try again.' });
  } finally {
    clearTimeout(timer);
  }
};

export const config = { path: '/api/canvas-feed' };
