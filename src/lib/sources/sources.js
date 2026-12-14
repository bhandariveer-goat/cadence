// The sync runner: fetches every connected calendar source, caches what it
// gets, and keeps one source's failure from affecting the others.
//
// Each source returns normalized data (busy-shaped events and task-shaped
// assignments), so neither the calendar UI nor the scheduler needs to know
// where anything came from.

import * as canvasFeed from './canvasFeed.js';
import * as google from './googleCalendar.js';
import { readICS, icsNotes } from '../calendar.js';
import { inLocalTime, contentKey } from '../mailEvents.js';
import { withLock, loadState } from '../store.js';

export const SOURCE_META = {
  canvasFeed: { label: 'Canvas calendar feed', short: 'Canvas' },
  google: { label: 'Google Calendar', short: 'Google' },
  googleFeed: { label: 'Google Calendar link', short: 'Google Calendar link' },
  outlookFeed: { label: 'Outlook calendar link', short: 'Outlook' },
  icloudFeed: { label: 'iCloud calendar link', short: 'iCloud' }
};

/** Does this look like Google Calendar's secret iCal address? */
export const looksLikeGoogleIcs = (url) => /^(https|webcal):\/\/calendar\.google\.com\/calendar\/ical\/[^/]+\/(private-[a-z0-9]+|public)\/basic\.ics$/i.test(String(url || '').trim());

/** An Outlook published calendar's ICS link (Microsoft 365 or Outlook.com). */
export const looksLikeOutlookIcs = (url) => /^(https|webcal):\/\/outlook\.(office365|office|live)\.com\/owa\/calendar\/[^/]+\/[^/]+(\/cid-[A-Za-z0-9]+)?\/(reach)?calendar\.ics$/i.test(String(url || '').trim());

/** An iCloud public calendar's link (usually given as webcal://). */
export const looksLikeIcloudIcs = (url) => /^(https|webcal):\/\/p\d{1,3}-(caldav|calendars)\.icloud\.com\/published\/\d{1,2}\/[A-Za-z0-9_-]{16,}$/i.test(String(url || '').trim());

/** The sources that are one read-only link, fetched through Cadence's server. */
export const LINK_FEEDS = {
  googleFeed: { name: 'Google Calendar', looksLike: looksLikeGoogleIcs },
  outlookFeed: { name: 'Outlook', looksLike: looksLikeOutlookIcs },
  icloudFeed: { name: 'iCloud', looksLike: looksLikeIcloudIcs }
};

/**
 * Fetch a calendar link (Google, Outlook or iCloud, through Cadence's server)
 * and turn it into busy time. Events marked "free" are left out, and so are
 * descriptions: only the title and time are kept, on this device.
 */
const ID_PREFIX = { googleFeed: 'gfeed', outlookFeed: 'ofeed', icloudFeed: 'ifeed' };
/** Fetches a calendar link (Google, Outlook or iCloud) and reads it as busy
    events, leaving out "free" ones and anything that is not a calendar. Also
    returns, as a warning, what in it Cadence could not read (a repeat pattern
    or a time zone it does not know), so the student is told, not misled. */
async function fetchLinkFeed(id, url, horizonDays, fetchImpl) {
  const name = LINK_FEEDS[id].name;
  const res = await fetchImpl(url);
  if (!res.ok) {
    let why = '';
    try { why = (await res.json()).error || ''; } catch { /* not from Cadence's server */ }
    throw new Error(why || `${name} answered ${res.status}`);
  }
  const text = await res.text();
  if (!text.includes('BEGIN:VCALENDAR')) throw new Error("That link didn't return a calendar");
  // Busy time only matters as far ahead as anything is planned: a one-off
  // event years away is not kept.
  const { events, notes } = readICS(text, { horizonDays, singleHorizonDays: horizonDays });
  return {
    events: events
      .filter((e) => !e.transparent)
      .map((e) => ({ ...e, id: `${ID_PREFIX[id]}_${e.id}`, source: id, description: '', url: '' })),
    warning: icsNotes(notes) || null
  };
}

/** A source that has never been connected. */
export function emptySource() {
  return { enabled: false, events: [], assignments: [], lastSync: null, error: null, syncing: false };
}

// Whether a source is switched on.
const ok = (state, id) => !!state.sources?.[id]?.enabled;

// A source that can't fetch on its own (a Canvas feed that came from an
// uploaded file rather than a link) stays enabled but sits out automatic
// runs, so autosync never marks it failed.
const runnable = (state, id) => (id === 'canvasFeed' || LINK_FEEDS[id] ? !!state.sources?.[id]?.url : true);

/**
 * Run one source. Throws on failure; the caller records the error so the
 * cached data from the last good run stays on screen.
 * @param {object} deps  { interactive: false } where no one is there to sign in (the background worker)
 */
export async function runSource(id, state, deps = {}) {
  const cfg = state.sources?.[id] || {};
  const horizon = (state.settings?.lookaheadDays ?? 14) + 30;

  if (id === 'canvasFeed') {
    if (!cfg.url) throw new Error('No Canvas feed URL saved');
    const { assignments, events } = await canvasFeed.fetchCanvasFeed(cfg.url, { horizonDays: horizon, ...(deps.feedFetch ? { fetchImpl: deps.feedFetch } : {}) });
    // The link these came from: only a list read from the link saved now
    // shows that an assignment is gone (replanner.js dropGoneFeedTasks).
    return { assignments, events, readFrom: cfg.url };
  }

  if (LINK_FEEDS[id]) {
    const name = LINK_FEEDS[id].name;
    if (!cfg.url) throw new Error(`No ${name} link saved`);
    if (!deps.serverFetch) throw new Error(`${name} links need Cadence's server, which this copy is not set up with`);
    const { events, warning } = await fetchLinkFeed(id, cfg.url, horizon, deps.serverFetch);
    return { assignments: [], events, ...(warning ? { warning } : {}) };
  }

  if (id === 'google') {
    if (!google.available()) throw new Error('Google sync needs the Chrome extension');
    const token = await google.freshToken(cfg, { interactive: deps.interactive !== false });
    const calendars = cfg.calendars?.length ? cfg.calendars : await google.listCalendars(token);
    const chosen = (cfg.selected?.length ? cfg.selected : calendars.filter((c) => c.selected).map((c) => c.id)) || ['primary'];
    const { events, errors } = await google.fetchEvents(token, { calendarIds: chosen, daysAhead: horizon });
    return { assignments: [], events, calendars, warning: errors.length ? errors.join('; ') : null };
  }

  throw new Error(`Unknown source ${id}`);
}

/**
 * Refresh every enabled source. Never throws: each result carries its own
 * error, and callers merge whatever succeeded.
 * @returns {{[id]: {ok, events, assignments, error, at, calendars?, warning?}}}
 */
export async function runAll(state, deps = {}, { only = null } = {}) {
  // Link calendars need Cadence's server; a caller without it (the
  // extension's background sync) leaves them to the panel, rather than
  // marking them failed every time.
  const ids = only ? [only] : Object.keys(SOURCE_META).filter((id) => ok(state, id) && runnable(state, id) && !(LINK_FEEDS[id] && !deps.serverFetch));
  const results = {};
  await Promise.all(ids.map(async (id) => {
    try {
      const data = await runSource(id, state, deps);
      results[id] = { ok: true, at: new Date().toISOString(), error: null, ...data };
    } catch (e) {
      results[id] = { ok: false, at: new Date().toISOString(), error: e.message || String(e) };
    }
  }));
  return results;
}

/** Fold results into state, keeping the previous cache when a source failed. */
export function applyResults(state, results) {
  state.sources ||= {};
  for (const [id, r] of Object.entries(results || {})) {
    const prev = state.sources[id] || emptySource();
    state.sources[id] = {
      ...prev,
      syncing: false,
      error: r.ok ? (r.warning || null) : r.error,
      lastSync: r.ok ? r.at : prev.lastSync,
      lastTry: r.at,
      events: r.ok ? (r.events || []) : prev.events,
      assignments: r.ok ? (r.assignments || prev.assignments) : prev.assignments,
      readFrom: r.ok ? (r.readFrom || null) : (prev.readFrom || null),
      ...(r.calendars ? { calendars: r.calendars } : {})
    };
  }
  return state;
}

/**
 * Fold a file the student uploaded into a source, the same shape a fetch
 * produces. Used for Canvas exports, where the browser can't fetch the feed.
 */
export function applyImported(state, id, { assignments = [], events = [] }) {
  state.sources ||= {};
  const prev = state.sources[id] || emptySource();
  state.sources[id] = {
    ...prev, enabled: true, fromFile: true, syncing: false, error: null, readFrom: null,
    assignments, events, lastSync: new Date().toISOString(), lastTry: new Date().toISOString()
  };
  return state;
}

/** Cached events from every enabled source, in Cadence's busy shape. Events
    found in email (state.sources.mail) keep the date and clock times the email
    gave, so their start and end are worked out again here in this computer's
    time (lib/mailEvents.js localTimes). */
export function sourceEvents(state) {
  const out = [];
  // The same email can reach Cadence twice, read in Gmail by the extension and
  // forwarded: its event is drawn once.
  const fromMail = new Set(((state.sources?.mail?.enabled && state.sources.mail.events) || []).map(contentKey));
  for (const [id, s] of Object.entries(state.sources || {})) {
    if (!s?.enabled) continue;
    for (const e of s.events || []) {
      if (id === 'forwarded' && fromMail.has(contentKey(e))) continue;
      out.push(id === 'mail' ? inLocalTime({ ...e, source: id }) : id === 'forwarded' ? inLocalTime(e) : { ...e, source: e.source || id });
    }
  }
  return out;
}

/** Is this source a calendar? Everything under sources is, except the events found in email, read or forwarded. */
export const isCalendar = (id) => id !== 'mail' && id !== 'forwarded';

/** Assignments the feed knows about, merged into tasks by the replanner. */
export function sourceAssignments(state) {
  const out = [];
  for (const [, s] of Object.entries(state.sources || {})) {
    if (!s?.enabled) continue;
    for (const a of s.assignments || []) out.push(a);
  }
  return out;
}

// Writing to Google Calendar, one push at a time across every Cadence page
// and the background worker (an extension's pages and its worker share these
// locks). Two pushes that overlapped each added the blocks the calendar was
// missing, so every new block appeared twice.
export const PUSH_LOCK = 'cadence-google-push';

/** Runs `fn(state)` holding the push lock, `state` being the plan as stored
    at that moment rather than a copy made before the wait: another page or
    the background worker may have changed it since (another plan, another
    calendar, adding turned off). `fn` must not push itself: it would wait for
    ever. */
export const withPushLock = (fn) => withLock(PUSH_LOCK, async () => fn(await loadState()));

// A Google sign-in that may write to the calendar.
const writeToken = (g, interactive) => google.freshToken(g, { scopes: [google.SCOPES.read, google.SCOPES.write], interactive });

/**
 * Mirror opted-in Cadence blocks onto Google Calendar.
 *
 * Needs the write scope, which is requested only when the student turns this
 * on. Returns what changed so callers can report it; throws only when the
 * whole run fails (the sign-in, or Google not answering), never for a single
 * event. It runs in the push lock, from the plan as stored when its turn
 * comes: `asked` is the copy the caller had, which only says whether there
 * is anything to do.
 */
export async function pushGoogle(asked, deps = {}, { daysAhead = 21 } = {}) {
  if (!asked?.sources?.google?.enabled || !asked.sources.google.push) return null;
  const { pushableBlocks } = await import('../replanner.js');
  return withPushLock(async (state) => {
    const g = state.sources?.google;
    if (!g?.enabled || !g.push) return null;
    const token = await writeToken(g, deps.interactive !== false);
    const desired = pushableBlocks(state, { daysAhead });
    const result = await google.reconcileBlocks(token, g.pushCalendarId || 'primary', desired, { daysAhead, now: Date.now() });
    return { ...result, desired: desired.length };
  });
}

/**
 * Takes every event Cadence added back off the calendar it writes to
 * (googleCalendar.js removeAllBlocks: only events carrying Cadence's tag,
 * never the student's own), then calls `then(count)`, and returns the count.
 * When any could not be removed it throws before `then`, so a caller that
 * turns adding off there leaves it on to try again, rather than leave events
 * behind that Cadence no longer looks after. It runs in the push lock, so no
 * push can add the blocks back between the two.
 */
export function removePushed({ then = null, interactive = true } = {}) {
  return withPushLock(async (state) => {
    const g = state.sources?.google || {};
    let removed = 0;
    try { removed = await google.removeAllBlocks(await writeToken(g, interactive), g.pushCalendarId || 'primary'); } catch (e) {
      // A calendar that no longer exists (the student deleted it on Google)
      // took Cadence's events with it, as in movePush. Counted as a failure,
      // it left adding on with a "try again" that could only fail again.
      if (e.code !== 404) throw e;
    }
    if (then) await then(removed);
    return removed;
  });
}

/**
 * Changes the calendar Cadence writes its blocks to. Its events on the one it
 * wrote to before are taken off that one first (only events carrying its
 * tag), so none are left there that Cadence no longer looks after. If that
 * fails, this throws and `then` is not called: the blocks keep going where
 * they went. `then(id)` stores the new choice inside the push lock, so no
 * push can write to the old calendar after it was cleared. Returns the
 * calendar written to before.
 */
export function movePush(to, { then, interactive = true } = {}) {
  return withPushLock(async (state) => {
    const g = state.sources?.google || {};
    const from = g.pushCalendarId || 'primary';
    // "primary" is Google's name for the student's main calendar, which the
    // list of calendars gives by its own id.
    const main = (g.calendars || []).find((c) => c.primary)?.id;
    const same = (a, b) => a === b || (!!main && [a, b].every((id) => id === 'primary' || id === main));
    if (!same(to, from)) {
      const token = await writeToken(g, interactive);
      try { await google.removeAllBlocks(token, from); } catch (e) {
        // A calendar that no longer exists took Cadence's events with it. On
        // one the student may now only read (Google refuses, 403), Cadence
        // can take nothing off, now or later: refusing to move kept it
        // writing where it no longer could, with no way to change that. A
        // refusal for another reason (too many requests) keeps it where it is.
        const gone = e.code === 404;
        const readOnly = e.code === 403 && !(await mayWrite(token, from));
        if (!gone && !readOnly) throw e;
      }
    }
    await then(to);
    return from;
  });
}

// Whether Google's list of the student's calendars says they may still change
// events on calendar `id`. Not knowing counts as yes.
async function mayWrite(token, id) {
  const calendars = await google.listCalendars(token).catch(() => null);
  return !calendars || calendars.some((c) => (c.id === id || (id === 'primary' && c.primary)) && c.canWrite);
}

export { canvasFeed, google };
