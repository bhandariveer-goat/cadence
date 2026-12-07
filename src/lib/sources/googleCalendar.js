// Google Calendar (read now, write in phase 2).
//
// Auth uses chrome.identity.launchWebAuthFlow with a *Web application* OAuth
// client, rather than getAuthToken, for two reasons: it works with an unpacked
// extension without pinning the extension id, and the same implicit flow can
// later serve the hosted web app. Tokens are short-lived (about an hour) and
// there is no refresh token in this flow, so renewal is a silent re-auth
// (prompt=none) that falls back to an interactive prompt only where the
// student is there to see it (never in the background worker).
//
// The token is held in memory (this page's, or the background worker's) and
// never written to storage: Google asks that OAuth tokens are not kept at rest
// unencrypted, and an hour-long token has no reason to be kept at all.
//
// Nothing here writes to the user's calendar yet; write support is gated behind
// a separate scope and an explicit opt-in.

import { CONFIG } from '../../config.js';
import { fetchJsonWithin } from '../util.js';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const API = 'https://www.googleapis.com/calendar/v3';
const TOKENINFO = 'https://oauth2.googleapis.com/tokeninfo';

/** How long one Calendar request may take, its answer included. Pushes wait
    for each other (sources.js pushGoogle), so a request that never answered
    would hold up every push after it. Tests shorten it. */
export const CALENDAR_LIMITS = { requestMs: 15000 };

export const SCOPES = {
  read: 'https://www.googleapis.com/auth/calendar.readonly',
  write: 'https://www.googleapis.com/auth/calendar.events'
};

/** Cadence tags everything it creates, so resync only ever touches its own events. */
export const CADENCE_TAG = { key: 'cadenceBlock', value: 'v1' };

// Signing in to Google needs the Chrome extension's identity API.
export const available = () => typeof chrome !== 'undefined' && !!chrome.identity?.launchWebAuthFlow;

// Where Google sends the student back after signing in. This exact address
// has to be listed on the OAuth client in Google Cloud.
export const redirectUri = () => (typeof chrome !== 'undefined' && chrome.identity?.getRedirectURL
  ? chrome.identity.getRedirectURL('google')
  : `${location.origin}/oauth.html`);

/** Reads the token (or the error) Google puts after the # in the return address. */
function parseFragment(url) {
  const frag = String(url || '').split('#')[1] || '';
  const p = new URLSearchParams(frag);
  return { accessToken: p.get('access_token'), expiresIn: Number(p.get('expires_in') || 0), error: p.get('error'), scope: p.get('scope') || '' };
}

/**
 * Ask Google for an access token.
 * @param {string} clientId  OAuth client id from Google Cloud Console
 * @param {object} opts      scopes[], interactive, loginHint
 * @returns {{accessToken, expiresAt, scopes}}
 */
export async function authorize(clientId, { scopes = [SCOPES.read], interactive = true, loginHint = '' } = {}) {
  if (!available()) throw new Error('Google sign-in needs the Cadence Chrome extension');
  if (!clientId) throw new Error('No Google client ID configured yet');

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: 'token',
    redirect_uri: redirectUri(),
    scope: scopes.join(' '),
    // Each sign-in carries only the scopes it asks for, so a Calendar token
    // never also carries Gmail access (or the reverse) once both are granted.
    include_granted_scopes: 'false',
    prompt: interactive ? 'consent' : 'none'
  });
  if (loginHint) params.set('login_hint', loginHint);

  const responseUrl = await new Promise((resolve, reject) => {
    chrome.identity.launchWebAuthFlow({ url: `${AUTH}?${params}`, interactive }, (r) => {
      const err = chrome.runtime.lastError;
      if (err || !r) reject(new Error(err?.message || 'Google sign-in was cancelled'));
      else resolve(r);
    });
  });

  const { accessToken, expiresIn, error, scope } = parseFragment(responseUrl);
  if (error || !accessToken) throw new Error(error === 'interaction_required' ? 'Google sign-in expired' : error || 'Google did not return a token');
  return { accessToken, expiresAt: Date.now() + (expiresIn || 3600) * 1000 - 60000, scopes: scope ? scope.split(' ') : scopes };
}

// The token, in memory only.
let held = null;

/** The OAuth client to sign in with: Cadence's own (src/config.js), or one the person set up on a copy without it. */
export const clientIdFor = (cfg) => String(CONFIG.googleClientId || cfg?.clientId || '').trim();

/** Keep a token Google just gave, in memory. */
export function hold(t) {
  held = t && t.accessToken ? { accessToken: t.accessToken, expiresAt: t.expiresAt || 0, scopes: t.scopes || [] } : null;
}

/** Forget the token (on disconnect, or when Google refuses it). Returns it while it still works. */
export function drop() {
  const was = held && Date.now() < held.expiresAt ? held.accessToken : null;
  held = null;
  return was;
}

/**
 * A valid token: the one held while it lasts, else a silent renewal, else,
 * when `interactive` (a student is there and asked for this), Google's
 * sign-in window. A held token that has more scopes than asked for is reused.
 */
export async function freshToken(cfg, { scopes, interactive = true } = {}) {
  const want = scopes || [SCOPES.read];
  if (held && Date.now() < held.expiresAt && want.every((s) => held.scopes.includes(s))) return held.accessToken;
  let t;
  const clientId = clientIdFor(cfg);
  try { t = await authorize(clientId, { scopes: want, interactive: false, loginHint: cfg.email }); }
  catch (e) {
    if (!interactive) throw e;
    t = await authorize(clientId, { scopes: want, interactive: true, loginHint: cfg.email });
  }
  hold(t);
  return t.accessToken;
}

/** A Google Calendar API call, with a time limit (CALENDAR_LIMITS) and plain
    errors for an expired session (401), a refused scope (403) and anything
    else. Each error from Google carries its status as `code`, so a caller can
    tell an event that is gone already (404, 410) from a failure. One that ran
    out of time has `timedOut` set (util.js fetchJsonWithin). */
async function api(path, token, { method = 'GET', body, query } = {}) {
  const url = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(query || {})) if (v != null) url.searchParams.set(k, v);
  const { res, data } = await fetchJsonWithin(url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  }, CALENDAR_LIMITS.requestMs);
  if (res.status === 401) { held = null; const e = new Error('Google session expired'); e.code = 401; throw e; }
  if (res.status === 403) { const e = new Error('Google denied that request. Check the scopes you granted.'); e.code = 403; throw e; }
  if (!res.ok) {
    const e = new Error(data?.error?.message || `Google Calendar error ${res.status}`);
    e.code = res.status;
    throw e;
  }
  return data;
}

/** The email a token belongs to and the scopes it was granted. */
export async function whoAmI(token) {
  const info = await fetch(`${TOKENINFO}?access_token=${encodeURIComponent(token)}`).then((r) => r.json()).catch(() => ({}));
  return { email: info.email || '', scopes: (info.scope || '').split(' ').filter(Boolean) };
}

/** The student's calendars, with which one is their main calendar, which are
    shown in Google, and which they can add events to. */
export async function listCalendars(token) {
  const data = await api('/users/me/calendarList', token, { query: { maxResults: 50, minAccessRole: 'reader' } });
  return (data.items || []).map((c) => ({
    id: c.id, name: c.summaryOverride || c.summary, primary: !!c.primary,
    color: c.backgroundColor || null, selected: c.selected !== false,
    canWrite: ['owner', 'writer'].includes(c.accessRole)
  }));
}

/** An event that shouldn't block homework time: declined, or marked "free". */
function isBusy(ev) {
  if (ev.transparency === 'transparent') return false;
  const me = (ev.attendees || []).find((a) => a.self);
  if (me?.responseStatus === 'declined') return false;
  if (ev.eventType === 'workingLocation' || ev.eventType === 'focusTime') return ev.eventType === 'focusTime';
  return true;
}

/** A Google event as a Cadence calendar item: when, what, which calendar,
    whether Cadence made it (its tag), and whether it counts as busy. */
function normalize(ev, calendar) {
  const allDay = !!ev.start?.date;
  const start = allDay ? new Date(`${ev.start.date}T00:00:00`) : new Date(ev.start.dateTime);
  const end = allDay ? new Date(`${ev.end.date}T00:00:00`) : new Date(ev.end.dateTime);
  return {
    id: `gcal_${calendar.id}_${ev.id}`,
    title: ev.summary || '(no title)',
    start: start.toISOString(),
    end: end.toISOString(),
    allDay,
    source: 'google',
    calendarId: calendar.id,
    calendarName: calendar.name,
    color: calendar.color,
    url: ev.htmlLink || null,
    location: ev.location || '',
    mine: ev.extendedProperties?.private?.[CADENCE_TAG.key] === CADENCE_TAG.value,
    busy: isBusy(ev),
    // Google makes an all-day event "Free" unless its owner picks "Busy", so
    // an all-day event that is busy was marked so on purpose (a tournament,
    // a trip). That is what lets it block the day (replanner.js blocksTime).
    ...(allDay ? { opaque: isBusy(ev) } : {})
  };
}

/**
 * Events across the chosen calendars, expanded (recurring events become
 * instances) and normalized to Cadence's busy shape.
 */
export async function fetchEvents(token, { calendarIds = ['primary'], daysBack = 1, daysAhead = 30 } = {}) {
  const timeMin = new Date(Date.now() - daysBack * 864e5).toISOString();
  const timeMax = new Date(Date.now() + daysAhead * 864e5).toISOString();
  const out = [];
  const errors = [];

  for (const id of calendarIds) {
    try {
      let pageToken;
      const calendar = { id, name: id === 'primary' ? 'Calendar' : id, color: null };
      do {
        const data = await api(`/calendars/${encodeURIComponent(id)}/events`, token, {
          query: { timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: 250, showDeleted: 'false', pageToken }
        });
        for (const ev of data.items || []) {
          if (ev.status === 'cancelled') continue;
          out.push(normalize(ev, { ...calendar, name: data.summary || calendar.name }));
        }
        pageToken = data.nextPageToken;
      } while (pageToken);
    } catch (e) {
      if (e.code === 401) throw e;           // token problem: let the caller re-auth
      errors.push(`${id}: ${e.message}`);
    }
  }
  return { events: out, errors };
}

// ------------------------------------------------------------------ write
//
// Cadence only ever touches events it created. Every write carries a private
// extended property (cadenceBlock=v1) plus a stable key, so a resync can match
// what it wrote last time even though re-planning gives blocks new ids.

export async function insertBlock(token, calendarId, block) {
  return api(`/calendars/${encodeURIComponent(calendarId)}/events`, token, { method: 'POST', body: toGoogleEvent(block) });
}

/** Moves or renames one of Cadence's events. The description is sent only
    when Cadence's own words for it changed (`description`), and the reminders
    never, so a note, a reminder or a colour the student set on the event in
    Google stays. */
export async function updateBlock(token, calendarId, googleId, block, { description = true } = {}) {
  const body = toGoogleEvent(block);
  delete body.reminders;
  if (!description) delete body.description;
  return api(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(googleId)}`, token, { method: 'PATCH', body });
}

/** Deletes one of Cadence's events. */
export async function deleteBlock(token, calendarId, googleId) {
  return api(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(googleId)}`, token, { method: 'DELETE' });
}

// The words Cadence puts in a block's event.
const wordsOf = (block) => block.description || 'Scheduled by Cadence';

// A short fingerprint of those words (FNV-1a), small enough to keep with the
// event, so a later sync can tell Cadence's own words changing (a course
// renamed, a new link) from a note the student added to the event on Google.
function fingerprint(text) {
  let h = 0x811c9dc5;
  for (const c of String(text)) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

/** A planned block as a Google event, tagged in its private properties as
    Cadence's, so later syncs find and change only Cadence's own events, and
    with the fingerprint of the words Cadence wrote in it. */
export function toGoogleEvent(block) {
  return {
    summary: block.title,
    description: wordsOf(block),
    start: { dateTime: new Date(block.start).toISOString() },
    end: { dateTime: new Date(block.end).toISOString() },
    reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 5 }] },
    extendedProperties: {
      private: { [CADENCE_TAG.key]: CADENCE_TAG.value, cadenceKey: block.key || '', cadenceItem: block.itemId || '', cadenceDesc: fingerprint(wordsOf(block)) }
    }
  };
}

/** Only events Cadence wrote, found by its private tag: those that end after
    `daysBack` days before `now` and start before `daysAhead` days after it
    (Google compares an event's end with timeMin and its start with timeMax). */
export async function listOwnBlocks(token, calendarId, { daysAhead = 21, daysBack = 1, now = Date.now() } = {}) {
  const out = [];
  let pageToken;
  do {
    const data = await api(`/calendars/${encodeURIComponent(calendarId)}/events`, token, {
      query: {
        timeMin: new Date(now - daysBack * 864e5).toISOString(),
        timeMax: new Date(now + daysAhead * 864e5).toISOString(),
        singleEvents: 'true', maxResults: 250, pageToken,
        privateExtendedProperty: `${CADENCE_TAG.key}=${CADENCE_TAG.value}`
      }
    });
    for (const ev of data.items || []) {
      if (ev.status === 'cancelled') continue;
      // The query asks Google for tagged events only; this checks each one
      // again, so nothing untagged is ever changed or deleted even if the
      // filter were ignored.
      if (ev.extendedProperties?.private?.[CADENCE_TAG.key] !== CADENCE_TAG.value) continue;
      out.push({
        googleId: ev.id,
        key: ev.extendedProperties?.private?.cadenceKey || '',
        itemId: ev.extendedProperties?.private?.cadenceItem || '',
        title: ev.summary || '',
        description: ev.description || '',
        // The fingerprint of the words Cadence last wrote in it; none on an
        // event written before Cadence kept one.
        wrote: ev.extendedProperties?.private?.cadenceDesc || '',
        start: ev.start?.dateTime || ev.start?.date || null,
        end: ev.end?.dateTime || ev.end?.date || null
      });
    }
    pageToken = data.nextPageToken;
  } while (pageToken);
  return out;
}

// Two times within a minute of each other count as the same.
const sameTime = (a, b) => Math.abs(+new Date(a) - +new Date(b)) < 60000;
// Google's answer for an event that is not there any more.
const alreadyGone = (e) => e?.code === 404 || e?.code === 410;
// A failure that stops the whole run rather than one event: the sign-in ran
// out (the caller signs in again), or Google stopped answering, when every
// request after it would only wait as long again.
const stopsAll = (e) => e?.code === 401 || !!e?.timedOut;

/**
 * Re-planning moves a block, and its key (its item and start) changes with
 * it. Each block not yet on the calendar takes an event of the same item, on
 * the same day, that the plan no longer has a place for. That event is moved,
 * so it keeps its Google id and anything the student added to it there,
 * rather than being deleted and made again. An item's blocks and events on a
 * day are paired in time order, the way that moves them least in all.
 * Pairing each block with the nearest event first swapped two parts' events,
 * and what the student added to each, when a whole evening moved by most of
 * an hour, and a tie went whichever way Google happened to list them.
 * Returns key -> event.
 */
function pairMoves(missing, stale) {
  // Each item's blocks and events, by their date on this computer's calendar.
  const days = new Map();
  const dayOf = (x) => {
    const k = `${x.itemId}|${new Date(x.start).toDateString()}`;
    if (!days.has(k)) days.set(k, { blocks: [], events: [] });
    return days.get(k);
  };
  for (const b of missing) if (b.itemId) dayOf(b).blocks.push(b);
  for (const e of stale) if (e.itemId) dayOf(e).events.push(e);
  const byStart = (x, y) => +new Date(x.start) - +new Date(y.start);
  const moves = new Map();
  for (const { blocks, events } of days.values()) {
    blocks.sort(byStart);
    events.sort(byStart);
    // All of the shorter list is paired, each with one of the longer.
    const flip = blocks.length > events.length;
    for (const [x, y] of inOrder(flip ? events : blocks, flip ? blocks : events)) {
      const [b, e] = flip ? [y, x] : [x, y];
      moves.set(b.key, e);
    }
  }
  return moves;
}

/**
 * Pairs each of `few` with one of `many` (both in time order, and `few` no
 * longer), keeping their order, so that the starts move least in all.
 * least[i][j] is the least movement that pairs the first i of `few` with as
 * many of the first j of `many`. Returns [one of few, one of many] pairs.
 */
function inOrder(few, many) {
  const gap = (i, j) => Math.abs(+new Date(few[i].start) - +new Date(many[j].start));
  const least = Array.from({ length: few.length + 1 }, (_, i) => new Array(many.length + 1).fill(i ? Infinity : 0));
  for (let i = 1; i <= few.length; i++) {
    for (let j = i; j <= many.length; j++) least[i][j] = Math.min(least[i][j - 1], least[i - 1][j - 1] + gap(i - 1, j - 1));
  }
  const pairs = [];
  for (let i = few.length, j = many.length; i > 0; j--) {
    // many[j - 1] is left out when the pairs without it move no more.
    if (least[i][j] === least[i][j - 1]) continue;
    pairs.push([few[i - 1], many[j - 1]]);
    i--;
  }
  return pairs;
}

/**
 * Make the calendar match `desired`: add what's missing, move what shifted,
 * remove what Cadence no longer plans. Untagged events are never read or
 * touched here: the query only returns Cadence's own, and each is checked again.
 *
 * Given `now`, the calendar is read around that moment and a block outside
 * what was read is left out: whether it is there already cannot be told, and
 * adding it could make a second copy (sources.js pushGoogle passes it).
 * @param {{key, itemId, title, start, end, description}[]} desired
 */
export async function reconcileBlocks(token, calendarId, desired, { daysAhead = 21, daysBack = 1, now = null } = {}) {
  const existing = await listOwnBlocks(token, calendarId, now == null ? { daysAhead, daysBack } : { daysAhead, daysBack, now });
  const byKey = new Map();
  const orphans = [];
  for (const e of existing) (e.key && !byKey.has(e.key) ? byKey.set(e.key, e) : orphans.push(e));

  const inView = now == null ? desired
    : desired.filter((b) => +new Date(b.end) > now - daysBack * 864e5 && +new Date(b.start) < now + daysAhead * 864e5);
  const wanted = new Map(inView.map((b) => [b.key, b]));
  const result = { created: 0, updated: 0, deleted: 0, map: {}, errors: [] };

  const stale = [...byKey.values()].filter((e) => !wanted.has(e.key));
  const moves = pairMoves([...wanted.values()].filter((b) => !byKey.has(b.key)), stale);
  const moved = new Set(moves.values());

  for (const [key, block] of wanted) {
    const prev = byKey.get(key) || moves.get(key);
    try {
      if (!prev) {
        const ev = await insertBlock(token, calendarId, block);
        result.created++;
        result.map[key] = ev?.id;
      } else {
        result.map[key] = prev.googleId;
        // Cadence's words are written again only when they changed, so a note
        // the student added on Google stays. An event from before Cadence kept
        // their fingerprint is judged by its text.
        const words = wordsOf(block);
        const reworded = prev.wrote ? prev.wrote !== fingerprint(words) : prev.description !== words;
        if (reworded || prev.key !== key || prev.title !== block.title || !sameTime(prev.start, block.start) || !sameTime(prev.end, block.end)) {
          await updateBlock(token, calendarId, prev.googleId, block, { description: reworded });
          result.updated++;
        }
      }
    } catch (e) {
      if (stopsAll(e)) throw e;
      result.errors.push(`${block.title}: ${e.message}`);
    }
  }

  // Removed: a block no longer planned that no moved block took, and every
  // orphan, which is a second copy of a block (left by a sync that stopped
  // part-way) or one with no key. A failed delete is reported, so the sync
  // does not say the calendar matches the plan while the block is still there.
  const gone = [...stale.filter((e) => !moved.has(e)), ...orphans];
  for (const e of gone) {
    try { await deleteBlock(token, calendarId, e.googleId); result.deleted++; } catch (err) {
      if (stopsAll(err)) throw err;
      if (!alreadyGone(err)) result.errors.push(`${e.title || 'A Cadence event'}: ${err.message}`);
    }
  }
  return result;
}

/** Take every Cadence event back off the calendar, leaving everything else
    alone, and return how many went. One Google says is gone already counts as
    gone. When any could not be removed, this throws once it has tried them
    all, saying how many are left; an expired sign-in or a Google that stopped
    answering stops it at once. */
export async function removeAllBlocks(token, calendarId, { daysAhead = 400 } = {}) {
  const mine = await listOwnBlocks(token, calendarId, { daysAhead, daysBack: 400 });
  let removed = 0;
  const failed = [];
  for (const e of mine) {
    try { await deleteBlock(token, calendarId, e.googleId); removed++; } catch (err) {
      if (stopsAll(err)) throw err;
      if (!alreadyGone(err)) failed.push(err);
    }
  }
  if (failed.length) throw Object.assign(new Error(`${failed[0].message} (${failed.length} left on the calendar)`), { code: failed[0].code, removed });
  return removed;
}
