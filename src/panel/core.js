// App state and the operations every screen shares: loading and saving, the
// merged plan (homework + commitments), the Canvas bridge, crew sync, check-ins
// and navigation. Views read `app` and call these; app.js wires up rendering.

import { loadState, saveState, update, useBucket, withLock, normalize, STATE_SCHEMA, stateKey } from '../lib/store.js';
import { POLICY_CHANGE } from '../lib/policy.js';
import { learn } from '../lib/estimator.js';
import { isStale } from '../lib/priority.js';
import { recomputeState, allBusy as busyFromState, plannable as taskPlannable, untouched } from '../lib/replanner.js';
import { runAll, applyResults, pushGoogle, SOURCE_META, sourceEvents, isCalendar } from '../lib/sources/sources.js';
import * as gmail from '../lib/sources/gmail.js';
import { clientIdFor } from '../lib/sources/googleCalendar.js';
import { noteUsage, forgetUsage, usageIsOn, usageConfigured } from '../lib/metrics.js';
import { findEvents, applyFound, alreadyRead, leaseHeld, nanoState, deleteEvent, undoDelete, dateOrder } from '../lib/mailEvents.js';
import * as canvas from '../lib/canvas.js';
import * as ai from '../lib/ai.js';
import { createSync } from '../lib/sync.js';
import { createCloud, adopt, hasSubstance, sessionFromLink, anonymousToken, portable, planPrint } from '../lib/cloud.js';
import { feedThroughServer } from '../lib/sources/canvasFeed.js';
import { schoolBlocks } from '../lib/daymodel.js';
import { settleBlock, currentBlock, nextDayBlock } from '../lib/scheduler.js';
import { CONFIG, cloudConfigured } from '../config.js';
import { weekProgress, settleStreak, showUpStreak, sessionMinutes, isFixed, weekStart } from '../lib/habits.js';
import { dateKey, addDays, startOfDay, atTime, uid, MIN, DAY } from '../lib/util.js';
import { mergePlans } from '../lib/merge.js';
import { setAside, asides, takeAside, dropAsides } from '../lib/aside.js';

export const params = new URLSearchParams(location.search);
// The website's pages (app.html, demo.html) carry class="web" on <body>. That,
// not whether the page is in a frame, is what makes this the website: the
// homepage shows the demo in an iframe, and treating every framed copy as the
// extension panel left that demo waiting for a Canvas page that was not there.
export const STANDALONE = document.body.classList.contains('web') || params.get('standalone') === '1' || window.parent === window;
export const insideCanvas = !STANDALONE;
/** The Canvas site holding this panel, as the browser itself reports it (a
    message from the page could say anything), or '' outside a Canvas site. */
export const canvasHere = () => (insideCanvas ? canvas.canvasOrigin(location.ancestorOrigins?.[0]) : '');
// The demo is its own page (demo.html) with its own storage. It is never a
// mode a real account can drift into: opening the app is always your week.
export const DEMO = STANDALONE && (document.body.dataset.demo === '1' || params.get('demo') === '1');
export const EMBEDDED = params.get('embed') === '1';
useBucket(DEMO ? 'demo' : 'real');
// The homepage's tour opens on Activities, which is what the page is about (autoplay.js).
const TOUR_FIRST = EMBEDDED && DEMO && params.get('autoplay') === '1' && !matchMedia('(prefers-reduced-motion: reduce)').matches;

export const app = {
  S: null,
  view: TOUR_FIRST ? 'activities' : 'today',
  stack: [],            // sub-screens opened from a tab, for Back
  usageOn: null,        // whether anonymous usage counts are on for this browser (lib/metrics.js); null until read
  ctx: {},              // Canvas page context from the content script
  courses: [],
  syncing: false,
  coach: null,
  sync: null,           // crew adapter (lib/sync.js)
  crew: { feed: [], partners: [], clubs: [], nudges: [], loaded: false, loading: false, error: null },
  guideId: null,
  clubId: null,
  planMode: 'week',
  planDay: null,
  weekOffset: 0,
  ob: null,
  cloud: null,          // account + sync client (lib/cloud.js), when configured
  signin: null          // draft state for the sign-in screen
};

/** Is someone signed in on this device (or looking at the demo)? */
export const signedIn = () => DEMO || (app.S?.account?.mode && app.S.account.mode !== 'none');

let renderFn = () => {};
// app.js hands over its draw function here, so views can redraw without
// importing app.js (which would import them back).
export const setRender = (fn) => { renderFn = fn; };
// Redraws the app from app.S and app's screen state.
export const render = () => renderFn();

// ------------------------------------------------------------ navigation

/** Switches to a tab, forgetting any screens opened on top of the last one. */
export function go(view) {
  app.stack = [];
  app.view = view;
  scrollTop();
  render();
}

/** Opens a screen on top of the current one (`data` is merged into app, for
    example which club to show); back() returns to where it was opened from. */
export function push(view, data = {}) {
  app.stack.push({ view: app.view });
  Object.assign(app, data);
  app.view = view;
  scrollTop();
  render();
}

/** Goes back to the screen this one was opened from, or Today. */
export function back() {
  const prev = app.stack.pop();
  app.view = prev?.view || 'today';
  scrollTop();
  render();
}

/** Which tab lights up: sub-screens belong to the tab they were opened from. */
export const activeTab = () => (app.stack.length ? app.stack[0].view : app.view);

// A new screen starts at its top.
// Remembers how far down the old page was (the homepage's tour slides it away from there).
const scrollTop = () => { const v = document.getElementById('view'); if (v) { app.leftScroll = v.scrollTop; v.scrollTop = 0; } };

// ---------------------------------------------------------------- bridge

// In the extension, the panel talks to its script on the Canvas page over
// Chrome's own messaging. Window messages could be read and answered by any
// script running on the Canvas page itself, so a made-up assignment could be
// passed off as one from Canvas; Chrome's messaging reaches only Cadence.
// Window messages remain for the panel outside the extension (its tests).
export const EXTENSION_BRIDGE = typeof chrome !== 'undefined' && !!chrome.tabs?.getCurrent && !!chrome.tabs?.sendMessage;
const NO_ANSWER = () => ({ ok: false, status: 0, data: { message: 'Canvas did not respond.' } });

const pending = new Map();
window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m || typeof m !== 'object') return;
  // Answers come from the Canvas page that holds this panel, never another frame.
  if (ev.source !== window.parent || window.parent === window) return;
  if (m.type === 'cadence:shown') {
    // Only a nudge to look again; what page this is comes over Chrome's messaging.
    if (EXTENSION_BRIDGE) ask('cadence:context').then((c) => { if (c && !('ok' in c)) app.ctx = c; });
    else app.ctx = m.context || app.ctx;
    return;
  }
  if (EXTENSION_BRIDGE) return;
  if (m.type === 'cadence:canvas:res' || m.type === 'cadence:context:res') {
    const r = pending.get(m.id);
    if (r) { pending.delete(m.id); r(m.payload ?? m.context); }
  }
});

let tabId;
/** Asks Cadence's script on the Canvas page, over Chrome's messaging, in this tab only. */
async function askExtension(type, extra, timeout) {
  try {
    if (tabId === undefined) tabId = (await chrome.tabs.getCurrent())?.id ?? null;
    if (tabId == null) return NO_ANSWER();
    const answer = await Promise.race([
      chrome.tabs.sendMessage(tabId, { type, ...extra }, { frameId: 0 }),
      new Promise((r) => setTimeout(() => r(null), timeout))
    ]);
    const got = type === 'cadence:context' ? answer?.context : answer?.payload;
    return got && typeof got === 'object' ? got : NO_ANSWER();
  } catch { return NO_ANSWER(); }
}

/** Asks the Canvas page that hosts Cadence (content.js) to do something only
    it can, like a Canvas API call with the student's session, and waits for
    the answer. After `timeout` milliseconds it answers itself with a failure,
    so a page that went away does not leave Cadence waiting forever. */
function ask(type, extra = {}, timeout = 15000) {
  if (EXTENSION_BRIDGE) return askExtension(type, extra, timeout);
  return new Promise((resolve) => {
    const id = uid('req');
    pending.set(id, resolve);
    window.parent.postMessage({ type, id, ...extra }, '*');
    setTimeout(() => {
      if (pending.has(id)) { pending.delete(id); resolve(NO_ANSWER()); }
    }, timeout);
  });
}
canvas.setTransport((req) => ask('cadence:canvas', { req }));

// ------------------------------------------------------------- lifecycle

// ---------------------------------------------------------------- invites
//
// A club or partner invite travels as a link: /app?join=<club code> or
// /app?partner=<invite code>. The code is kept in this browser until it is
// used, because the person opening it usually has to sign in first, and an
// email sign-in link can land in another tab. Partners and clubs need an
// email account, so it is offered once one is signed in (views/crew.js).

const INVITE_SLOT = 'cadence.pending-invite';
const INVITE_CODE = /^[A-Z0-9][A-Z0-9-]{3,31}$/;

/** Keeps an invite code from the address (?join= for a club, ?partner= for a
    partner) until the student is signed in and can be asked to accept it. */
function captureInvite() {
  if (DEMO || !STANDALONE) return;           // the demo never takes or offers a real invite
  const join = params.get('join'), partner = params.get('partner');
  if (join == null && partner == null) return;
  const code = String(join ?? partner).trim().toUpperCase();
  if (INVITE_CODE.test(code)) {
    try { localStorage.setItem(INVITE_SLOT, JSON.stringify({ kind: join != null ? 'club' : 'partner', code, at: Date.now() })); } catch { /* storage refused: the code is still in the message they were sent */ }
  }
  const url = new URL(location.href);
  url.searchParams.delete('join');
  url.searchParams.delete('partner');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
}

/** The invite waiting in this browser, if any, for up to two weeks. */
export function pendingInvite() {
  try {
    const v = JSON.parse(localStorage.getItem(INVITE_SLOT) || 'null');
    if (!v || !INVITE_CODE.test(v.code || '') || !['club', 'partner'].includes(v.kind) || Date.now() - v.at > 14 * DAY) return null;
    return v;
  } catch { return null; }
}
// Forgets a saved invite link (after it was used or turned down).
export function clearPendingInvite() { try { localStorage.removeItem(INVITE_SLOT); } catch { /* nothing to clear */ } }

/** The link that invites someone, or null where this copy does not know its own address. */
export function inviteLink(kind, code) {
  const base = /^https?:$/.test(location.protocol) && STANDALONE ? location.origin
    : CONFIG.site?.domain ? `https://${CONFIG.site.domain}` : null;
  if (!base || !code) return null;
  const url = new URL('/app', base);
  url.searchParams.set(kind === 'club' ? 'join' : 'partner', code);
  return url.href;
}

/** Starts the app: reads a sign-in link from the address, loads the saved
    plan (and the sample week in the demo), asks the Canvas page for its
    address and course when inside it, connects to the account, starts
    watching for changes, then
    brings the plan, the account and the calendars up to date. */
export async function boot() {
  captureInvite();
  // Someone opening a sign-in link arrives with the session in the address.
  // It is read and taken out of the address before anything else happens, so
  // it is not left in the address bar or in the browser's history.
  // The same for a page coming back from Google's sign-in (?code=).
  const google = !DEMO && STANDALONE ? googleReturn() : null;
  const link = !google && !DEMO && STANDALONE ? sessionFromLink(location.hash) : null;
  if (link) history.replaceState(history.state, '', location.pathname + location.search);

  app.S = await loadState();
  if (DEMO) await seedDemo({ onlyIfStale: true });
  if (insideCanvas) app.ctx = await ask('cadence:context');
  app.courses = app.S.courses || [];

  if (!DEMO && cloudConfigured()) {
    app.cloud = createCloud({
      url: CONFIG.supabaseUrl, anonKey: CONFIG.supabaseKey, session: app.S.cloud?.session || null,
      onSession: (session) => persist((st) => { st.cloud.session = session; }, { recalc: false, edit: false }),
      // Another open page may have renewed the session since this one loaded.
      stored: async () => (await loadState()).cloud?.session || null
    });
  }
  rebuildSync();
  if (app.cloud) { watchAccount(); watchStoredAccount(); }
  if (STANDALONE) watchSources();
  if (google && app.cloud) await finishGoogle(google);
  if (link && app.cloud) await arriveByLink(link);
  // The same thing arriving on a page that is already open (the link's
  // address pasted into this tab) changes only the part after the #, which
  // does not reload the page, so it is watched for.
  if (app.cloud && STANDALONE) {
    window.addEventListener('hashchange', async () => {
      const late = sessionFromLink(location.hash);
      if (!late) return;
      history.replaceState(history.state, '', location.pathname + location.search);
      await arriveByLink(late);
      render();
      if (signedIn() && app.cloud.signedIn) syncDown();
    });
  }

  // Plans are time-sensitive and streaks depend on yesterday: settle both on open.
  app.S = await update((st) => { settleStreak(st, new Date()); recompute(st); return st; });
  render();
  updateBadge();
  retireServiceWorker();

  if (!signedIn()) {
    // Inside Canvas the student is already signed in to school; offer that name.
    if (insideCanvas) offerCanvasName();
    return;
  }
  if (insideCanvas && !app.S.profile.name) fetchName();
  if (app.cloud?.signedIn || app.S.account?.mode === 'guest') await syncDown();
  // Left over from an earlier visit: a guest account whose week went to an
  // account, and a registration that could not be recorded then.
  if (app.S.cloud?.guestLeft) dropGuest();
  if (app.S.cloud?.registerDue && app.S.account?.mode === 'cloud' && app.cloud?.signedIn) {
    app.cloud.register({ policy: POLICY_CHANGE.date }).then(() => update((st) => { st.cloud.registerDue = false; return st; })).catch(() => {});
  }
  if (insideCanvas && app.S.profile.onboarded && shouldAutoSync()) syncCanvas({ quiet: true });
  if (app.S.profile.onboarded && sourcesStale()) refreshSources({ quiet: true });
  if (app.S.profile.onboarded) watchMail();
  startUsage();
  // The website shows the events the extension in this browser found in email.
  if (app.S.profile.onboarded && !DEMO && !inExtension() && CONFIG.extensionId) import('./mailbridge.js').then((b) => b.startMailBridge());
  // Events found in email the student forwards to their Cadence address.
  if (app.S.profile.onboarded && !DEMO) import('./forwarding.js').then((f) => f.startForwarding());
  if (app.sync.available && app.S.profile.onboarded) loadCrew();
}

// ------------------------------------------------------- anonymous usage counts

let usageStarted = false;

/**
 * Anonymous counts of use (lib/metrics.js), when this copy has them switched
 * on. The people who agreed to the privacy policy before it said so are shown
 * what changed once, and are counted only after they have seen it. Counted:
 * now, whenever the page is shown again, and after changes to the plan (which
 * is when a milestone such as the first assignment becomes true).
 */
function startUsage() {
  if (usageStarted || DEMO || !usageConfigured()) return;
  usageStarted = true;
  usageIsOn().then((on) => { app.usageOn = on; render(); });
  import('./views/agent.js').then((m) => m.askPolicyNotice?.()).catch(() => {}).finally(() => noteUsage(app.S, { demo: DEMO }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') noteUsage(app.S, { demo: DEMO }); });
}

/** Crew (partners, clubs) rides on the same sign-in as everything else. */
export function rebuildSync() {
  // Crew needs an account: a guest's anonymous one is refused by the database.
  app.sync = createSync(app.S, { demo: DEMO, cloud: app.S?.account?.mode === 'cloud' ? app.cloud : null });
  app.crew = { feed: [], partners: [], clubs: [], nudges: [], loaded: false, loading: false, error: null };
}

/**
 * Cadence shipped a service worker for a while, and it kept serving old files
 * after every deploy. The site no longer installs one; anything left over from
 * an earlier visit is removed here.
 */
function retireServiceWorker() {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister())).catch(() => {});
  if (window.caches?.keys) caches.keys().then((keys) => keys.filter((k) => k.startsWith('cadence')).forEach((k) => caches.delete(k))).catch(() => {});
}

/**
 * Lay down the demo week. Due dates and check-ins are written relative to
 * today, so the seed is re-run whenever it was made on an earlier day;
 * otherwise a demo left open overnight slowly fills with overdue work.
 */
async function seedDemo({ onlyIfStale = false } = {}) {
  const today = dateKey(new Date());
  const empty = !app.S.commitments.length && !Object.keys(app.S.tasks).length;
  if (onlyIfStale && !empty && app.S.demoSeed === today) return;

  const { mockTasks, mockCommitments, mockCheckins, mockCourses, mockLogs, mockEvents } = await import('./mock.js');
  app.S = await update((st) => {
    st.tasks = Object.fromEntries(mockTasks().map((t) => [t.id, t]));
    st.commitments = mockCommitments();
    st.checkins = mockCheckins();
    st.busy = mockEvents();
    st.courses = mockCourses;
    st.profile.name = 'Fiona';
    st.profile.onboarded = true;
    st.account = { mode: 'demo', id: null, email: '', name: 'Fiona', createdAt: new Date().toISOString() };
    st.dismissed = {};
    st.dayOverrides = {};
    st.plan = null;
    st.streak = { freezes: 1, frozenDays: [], best: 0, lastAward: null };
    st.model = { biases: {}, globalFactor: 1 };
    for (const l of mockLogs) st.model = learn(st.model, l);
    st.logs = mockLogs.map((l) => ({ ...l, at: new Date().toISOString() }));
    settleStreak(st, new Date());
    // A demo that says "0-day streak" under 40 check-ins reads as broken.
    st.streak.best = Math.max(st.streak.best, showUpStreak(st).days, 18);
    st.demoSeed = today;
    return st;
  });
}

// ------------------------------------------------------------- accounts
//
// See docs/design/ACCOUNTS.md. Someone here is one of: a guest (Continue as
// Guest: a Supabase anonymous account, made in the background, whose plan is
// saved like any other), an account (an email with a password or a code, or
// Google), a name kept in this browser only (from before guests, or a copy
// with no database), or the demo. Signing in to an account changes nothing
// here until its plan has been read and, if two plans meet, the person has
// chosen (enter). Signing out never deletes anything; deleting is
// deleteAccount, on a screen of its own (views/manage.js).

/** Does this account keep a copy of its plan in the database: an account, or a guest? */
export const keepsCopy = (a = app.S?.account) => a?.mode === 'cloud' || a?.mode === 'guest';

/** A connection to the account service of its own. Its session is kept by it
    alone until the account it signed in to is ready to be used here. */
const newCloud = () => createCloud({ url: CONFIG.supabaseUrl, anonKey: CONFIG.supabaseKey });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Start an account that lives in this browser: a name, nothing else. Only
    where there is no database (src/config.js); everywhere else that is a guest. */
export async function signInLocal(name) {
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) throw new Error('Enter a name for Cadence to call you.');
  await persist((st) => {
    st.account = { mode: 'local', id: null, email: '', name: clean, createdAt: new Date().toISOString() };
    st.profile.name = clean;
    consentNow(st);
  }, { recalc: false });
  keepStorage();
}

/** Record agreeing to the terms and the privacy policy: when, and which
    version of the policy, so a later change is announced (lib/policy.js).
    Someone who agreed before keeps their date, and is told about the change. */
function consentNow(st) {
  if (st.profile.consentedAt) return;
  st.profile.consentedAt = consentStamp();
  if (st.profile.consentedAt) st.profile.policySeen = POLICY_CHANGE.date;
}

/** When the sign-in screen's "13 or older, I agree" box was ticked in this browser. */
function consentStamp() {
  try { return localStorage.getItem('cadence.consented-at') || null; } catch { return null; }
}

/** Notes, in this browser, that the person has just agreed (the box on Create
    Account, or the words beside Continue as Guest). */
export function noteConsent() {
  try { if (!localStorage.getItem('cadence.consented-at')) localStorage.setItem('cadence.consented-at', new Date().toISOString()); } catch { /* recorded with the plan instead */ }
}

/**
 * Ask the browser not to clear this site's storage on its own. Without it,
 * Safari drops a site's storage after a week without a visit, and an account
 * that lives only in this browser goes with it. Browsers may say no; nothing
 * depends on the answer.
 */
export function keepStorage() {
  try { navigator.storage?.persist?.().catch(() => {}); } catch { /* not offered here */ }
}

// ------------------------------------------------------------------ guests

/** Continue as Guest. The week starts here at once, offline too, and is saved
    to a guest account as soon as one can be made (ensureGuest). The words next
    to the button say that pressing it agrees to the terms. */
export async function startGuest() {
  if (!cloudConfigured()) throw new Error('Saving a guest week needs Cadence\'s database, which this copy does not have. Start with a name instead.');
  noteConsent();
  guestRetry = 0;                         // pressing the button is worth trying again at once
  await persist((st) => {
    st.account = { mode: 'guest', id: null, email: '', name: '', createdAt: new Date().toISOString() };
    consentNow(st);
    Object.assign(st.cloud, { session: null, seenAt: null, sentAt: null, sentPrint: null, error: null, conflict: false });
  }, { recalc: false });
  keepStorage();
  app.cloud.resume(null);
  rebuildSync();
  syncDown();
}

let guestRetry = 0;
/**
 * The guest's account in the database: the session already saved here (by
 * this page or another), or a new one. Runs inside the sync queue, so one page
 * at a time; after a refusal it waits before asking again.
 */
async function ensureGuest() {
  if (app.S.account?.mode !== 'guest' || app.cloud.signedIn) return;
  const kept = app.S.cloud?.session;
  if (kept && app.cloud.resume(kept)) {
    if (!app.S.account.id || app.S.account.id === app.cloud.user()?.id) return claimGuest();
    await app.cloud.forget();                 // someone else's session: not this guest's
  }
  if (Date.now() < guestRetry) return;
  try { await app.cloud.startGuest(); }
  catch (e) {
    guestRetry = Date.now() + (e.status === 429 ? 5 : 1) * MIN;
    const said = e.status === 429 ? 'Many people started as guests on this network in the last hour. Your week is safe in this browser and is saved as soon as Cadence lets it in.'
      : e.offline ? 'Your week is safe in this browser. It is saved to Cadence when there is a connection.' : e.message;
    app.S = await update((st) => { st.cloud.error = said; return st; });
    return;
  }
  await claimGuest();
}

/** Takes the guest account just made (or found) as this browser's, unless
    the person left guest mode meanwhile. A different account from the one the
    plan was last saved to (that one was cleaned up) starts its copy afresh. */
async function claimGuest() {
  const user = app.cloud.user();
  app.S = await update((st) => {
    if (st.account?.mode !== 'guest') return st;
    if (st.account.id && st.account.id !== user.id) Object.assign(st.cloud, { seenAt: null, sentAt: null, sentPrint: null });
    st.account.id = user.id;
    st.cloud.session = app.cloud.session;
    st.cloud.error = null;
    return st;
  });
  if (app.S.account?.mode !== 'guest') await app.cloud.forget();
}

/**
 * The guest signed in here has an email or Google now. It is the same
 * account, with the same row, so nothing moves and nothing can be doubled.
 * Its password (typed on Create Account) is set now, and the registration
 * recorded; either is tried again later if it cannot be done now.
 */
async function becomeAccount({ password = '' } = {}) {
  const user = app.cloud.user();
  let passwordError = '';
  if (password) { try { await app.cloud.setPassword(password); } catch (e) { passwordError = e.message; } }
  const registered = await app.cloud.register({ policy: POLICY_CHANGE.date, fromGuest: true }).then(() => true, () => false);
  try { localStorage.setItem(HAD_ACCOUNT, '1'); } catch { /* the screen just opens on Create Account */ }
  await persist((st) => {
    st.account = { ...st.account, mode: 'cloud', id: user.id, email: user.email };
    st.cloud.session = app.cloud.session;
    st.cloud.registerDue = !registered;
  }, { recalc: false, edit: false });
  rebuildSync();
  syncDown();
  return { done: true, passwordError, became: true };
}

/** After an answer was lost: is the guest signed in here an account now? */
async function becameAccount() {
  if (app.S.account?.mode !== 'guest' || !app.cloud?.signedIn) return false;
  try { const u = await app.cloud.renew(); return !!u && !u.anonymous && u.id === app.S.account.id; } catch { return false; }
}

// ------------------------------------------------------- making an account

/** Where an emailed link comes back to: this app, on the website. */
const signInReturn = () => (/^https?:$/.test(location.protocol) ? new URL('/app', location.origin).href
  : CONFIG.site?.domain ? `https://${CONFIG.site.domain}/app` : '');

/**
 * Create Account with an email: emails a code. A guest keeps its own account,
 * which gets the email ('guest'); anyone else, or a guest whose email already
 * has an account, gets the code that makes or opens that account ('new'). The
 * reply is the same either way, so no one can use this to learn who has an
 * account.
 */
export async function sendRegistrationCode(email) {
  if (!app.cloud) throw new Error('Accounts are not set up for this copy of Cadence.');
  if (app.S.account?.mode === 'guest') {
    await syncDown();
    if (app.cloud.signedIn && app.cloud.user()?.anonymous) {
      try { await app.cloud.addEmail(email, signInReturn()); await noteSignInEmail(email); return 'guest'; }
      catch (e) { if (e.code !== 'email_exists') throw e; }
    }
  }
  await app.cloud.sendCode(email, signInReturn());
  await noteSignInEmail(email);
  return 'new';
}

/** The code from that email. `kind` is what sendRegistrationCode returned. */
export async function confirmRegistration(email, code, { kind, password = '', name = '' } = {}) {
  if (kind === 'guest') {
    try { await app.cloud.confirmEmail(email, code); }
    catch (e) { if (!(await becameAccount())) throw e; }      // it may have worked, and only the answer was lost
    return becomeAccount({ password });
  }
  return enter((c) => c.verify(email, code, name), { consented: true, name, password });
}

// ---------------------------------------------------------------- signing in

/** Sign In with an email and password. */
export const signInPassword = (email, password) => enter((c) => c.signInWithPassword(email, password));

/** Forgot password: a code to the email, which signs in. An address with no
    account gets no email, and is told the same as one with an account. */
export async function sendSignInCode(email) {
  if (!app.cloud) throw new Error('Accounts are not set up for this copy of Cadence.');
  try { await app.cloud.sendCode(email, signInReturn(), { create: false }); }
  catch (e) { if (e.code !== 'otp_disabled') throw e; }
  await noteSignInEmail(email);
}
/** The code from that email. */
export const signInWithCode = (email, code) => enter((c) => c.verify(email, code, ''));

// Whether an email account has been used in this browser before, so the
// sign-in screen opens on "Sign In" rather than "Create Account". Only a
// yes or no: no email or anything else about the account is kept for this.
const HAD_ACCOUNT = 'cadence.had-account';
// Has an account ever been made on this device? A yes or no, so the sign-in screen can offer to sign in instead of make one.
export const hadAccount = () => { try { return localStorage.getItem(HAD_ACCOUNT) === '1'; } catch { return false; } };
// Forgotten when the account is deleted, so the screen offers to make one again.
export const forgetHadAccount = () => { try { localStorage.removeItem(HAD_ACCOUNT); } catch { /* nothing stored */ } };

/**
 * Signing in, made safe. `how` signs in a connection of its own; nothing here
 * changes until the account's plan is read and any question about it is
 * answered. Returns {done}, {conflict} or {finish}; for the last two the
 * sign-in waits in app.entry for the person's answer (chooseEntry,
 * finishRegistration). If the plan cannot be read, the sign-in is undone and
 * nothing here has changed.
 */
async function enter(how, { consented = false, name = '', password = '' } = {}) {
  if (!app.cloud) throw new Error('Accounts are not set up for this copy of Cadence.');
  const next = newCloud();
  await how(next);
  const user = next.user();
  try { localStorage.setItem(HAD_ACCOUNT, '1'); } catch { /* the screen just opens on Create Account */ }
  let passwordError = '';
  if (password) { try { await next.setPassword(password); } catch (e) { passwordError = e.message; } }
  let remote = null;
  for (let attempt = 0; ; attempt++) {
    try { remote = await next.pull(); break; } catch {
      if (attempt < 2) { await wait(700); continue; }
      await next.signOut();
      throw new Error('You were signed in, but your saved plan could not be loaded, so nothing was changed. Check your connection and sign in again.');
    }
  }
  const entry = { next, user, remote, name, passwordError };
  // 13 or older and the terms: asked of a new account, never of a returning one.
  // An email account an older copy of Cadence made agreed there, and its plan says when.
  const known = await next.registered().catch(() => null);
  if (known === false) {
    const agreedBefore = !!remote?.data?.profile?.consentedAt && user.providers.includes('email');
    if (!consented && !agreedBefore) { app.entry = entry; return { finish: true, passwordError }; }
    const ok = await next.register({ policy: POLICY_CHANGE.date }).then(() => true, () => false);
    if (!ok && !user.providers.includes('email')) { app.entry = entry; return { finish: true, passwordError }; }
  }
  return { ...(await place(entry)), passwordError };
}

/** The sign-in waiting in app.entry, now that the box is ticked. */
export async function finishRegistration() {
  const entry = app.entry;
  if (!entry) throw new Error('Sign in again.');
  await entry.next.register({ policy: POLICY_CHANGE.date });
  return place(entry);
}

/** Not now, at that step: the sign-in is dropped, and an account Google made
    a moment ago, with nothing in it, is deleted again. */
export async function cancelRegistration() {
  const entry = app.entry;
  app.entry = null;
  if (!entry) return;
  if (!entry.remote && !entry.user.providers.includes('email')) await entry.next.deleteAccount('DELETE').catch(() => {});
  await entry.next.signOut();
}

/** Two plans meet (this browser's and the account's) only if both hold
    something; then the person chooses. Otherwise the sign-in goes ahead. */
async function place(entry) {
  const same = app.S.account?.mode === 'cloud' && app.S.account.id === entry.user.id && !!app.S.cloud?.seenAt;
  if (!same && entry.remote && hasSubstance(app.S)) { app.entry = entry; return { conflict: true }; }
  await settleEntry(entry, same ? 'same' : entry.remote ? 'account' : 'device');
  return { done: true };
}

/** "Which plan?" answered for a sign-in: 'both', 'account' or 'device'. */
export async function chooseEntry(choice) {
  const entry = app.entry;
  if (!entry) throw new Error('Sign in again.');
  const added = await settleEntry(entry, choice);
  app.entry = null;
  return added;
}

/**
 * Switches this browser to the account `entry` signed in to. The account gets
 * the result first, so if saving fails nothing here has changed. What is not
 * kept is set aside here for 30 days (lib/aside.js), and a guest left behind
 * is deleted once the account has the week. Returns what was brought along.
 */
async function settleEntry(entry, choice) {
  const { next, user } = entry;
  let { remote } = entry;
  const here = await loadState();
  const was = here.account || {};
  const guest = was.mode === 'guest' && was.id && was.id !== user.id && here.cloud?.session ? { id: was.id, session: here.cloud.session } : null;
  let plan = null, added = null, at = remote?.editedAt || null;
  for (let round = 0; choice === 'both' || choice === 'device'; round++) {
    const mine = portable(here);
    if (choice === 'both') ({ plan, added } = mergePlans(normalize(structuredClone(remote.data)), mine));
    else plan = mine;
    const stamp = new Date().toISOString();
    try { at = await next.push({ ...plan, editedAt: stamp }, { expect: remote?.editedAt || null }); break; }
    catch (e) {
      if (!e.changed || round >= 2) throw e;
      remote = await next.pull();            // saved somewhere else meanwhile: join again with what is there now
    }
  }
  if (choice === 'account' && hasSubstance(here)) await setAside({ why: 'choice', state: here });
  if (choice === 'device' && remote && hasSubstance(remote.data || {})) await setAside({ why: 'choice', state: { ...normalize(structuredClone(remote.data)), account: { mode: 'cloud', id: user.id, email: user.email, name: '' } } });
  const now = new Date().toISOString();
  app.S = await update((local) => {
    const base = choice === 'same' ? local : normalize(structuredClone(choice === 'account' ? remote.data : plan));
    const st = choice === 'same' ? local : { ...adopt(local, base), editedAt: choice === 'account' ? remote.editedAt : at };
    const known = st.account?.name || st.profile.name || local.account?.name || '';
    st.account = { mode: 'cloud', id: user.id, email: user.email, name: String(entry.name || known || '').trim(), createdAt: local.account?.createdAt || now };
    if (st.account.name) st.profile.name = st.account.name;
    consentNow(st);
    st.cloud = { ...st.cloud, session: next.session, pulledAt: now, error: null, conflict: false, sentAt: null, sentPrint: null };
    if (choice !== 'same') st.cloud.seenAt = choice === 'account' ? remote.editedAt : at;
    if (guest) st.cloud.guestLeft = guest;
    recompute(st);
    return st;
  });
  app.cloud.resume(next.session);
  if (entry.name && app.S.account.name) app.cloud.setName(app.S.account.name).catch(() => {});
  document.dispatchEvent(new Event('cadence:edited'));
  rebuildSync();
  if (choice === 'same') await syncDown();
  dropGuest();
  updateBadge();
  return added;
}

/** A guest account left behind when its week went to an account: deleted,
    now or at a later open if that fails. */
async function dropGuest() {
  const g = app.S?.cloud?.guestLeft;
  if (!g?.session || !cloudConfigured()) return;
  const c = createCloud({ url: CONFIG.supabaseUrl, anonKey: CONFIG.supabaseKey, session: g.session });
  try { await c.deleteAccount('DELETE'); }
  catch (e) { if (!e.said && e.status !== 401 && !/session ended/i.test(e.message)) return; }
  app.S = await update((st) => { st.cloud.guestLeft = null; return st; });
}

/**
 * Step two the other way: the email had a link in it and this is where it
 * led. A link for the account signed in here (a guest adding an email) keeps
 * it; any other is a sign-in, made the same safe way as with a code.
 */
export async function arriveByLink(link) {
  // Signed out, the reason goes on the sign-in screen. Signed in, that screen
  // is not showing, so it is handed to the app to say once it has drawn.
  const fail = (message) => { if (signedIn()) app.linkProblem = message; else app.signin = { step: 'start', error: message, errorFor: 'email' }; };
  if (link.error) return fail(link.error);
  try {
    // Already signed in here: the link may only be for that account.
    // Otherwise, only for the address a code was asked for from this browser
    // in the last hour (noteSignInEmail).
    const mine = keepsCopy(app.S.account) && app.cloud.signedIn ? app.S.account.id : null;
    const asked = app.S.cloud?.linkAsked;
    const recent = asked && Date.now() - Number(asked.at) < 3600e3 ? String(asked.email || '') : '';
    if (mine) {
      const c = newCloud();
      await c.adoptLink(link, { onlyFor: mine });
      app.cloud.resume(c.session);
      await persist((st) => { st.cloud.session = c.session; st.cloud.linkAsked = null; }, { recalc: false, edit: false });
      if (app.S.account.mode === 'guest' && !c.user().anonymous) await becomeAccount();
      return;
    }
    const r = await enter((c) => c.adoptLink(link, { expectEmail: recent }));
    app.S = await update((st) => { if (st.cloud) st.cloud.linkAsked = null; return st; });
    app.signin = r.conflict ? { step: 'conflict' } : r.finish ? { step: 'finish' } : app.S.account?.name ? null : { step: 'name' };
  } catch (e) { fail(e.message); }
}

/** Notes that this browser asked for a sign-in email for `email`, so a link
    from that email is accepted here for the next hour (arriveByLink). Kept
    with the device's own sync details, never in what goes to the account. */
export async function noteSignInEmail(email) {
  app.S = await update((st) => { st.cloud.linkAsked = { email: String(email || '').trim(), at: Date.now() }; return st; });
}

/** Give the account the name its owner wants to be called. */
export async function nameAccount(name) {
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) throw new Error('Enter a name for Cadence to call you.');
  await persist((st) => { st.account.name = clean; st.profile.name = clean; }, { recalc: false });
  // The profile row is what partners and clubs see; the plan does not wait on it.
  if (app.S.account?.mode === 'cloud') { try { await app.cloud?.setName(clean); } catch { /* written again the next time the name is saved */ } }
}

/** Is there an unanswered "which plan?" question on this device? */
export const planConflict = () => !DEMO && !!app.S?.cloud?.conflict;

/** Answer it, for an account this device was already using: keep the
    account's plan, or this device's. The one not kept is set aside. */
export async function resolvePlanConflict(keep, remote = null) {
  if (keep === 'cloud') {
    const saved = (await app.cloud.pull().catch(() => null)) || remote;
    if (!saved) throw new Error('Could not load the plan saved to your account. Try again.');
    const here = await loadState();
    if (hasSubstance(here)) await setAside({ why: 'choice', state: here }).catch(() => {});
    // The student chose this plan over the one here, unsaved changes and all.
    await adoptRemote(saved, { overUnsaved: true });
  } else {
    if (!await pushNow({ force: true })) throw new Error('Could not save to your account. Check your connection and try again.');
    render();
  }
}

// ------------------------------------------------------------ Google sign-in

const GOOGLE_SLOT = 'cadence.google-pending';
/** Is Continue with Google offered? Only once its owner has switched it on (docs/GOOGLE_SIGN_IN.md). */
export const googleReady = () => !!CONFIG.googleSignIn && cloudConfigured() && !DEMO;
const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
// Chrome's window for signing in, in the extension; the page itself goes to Google on the website.
const chromeSignIn = () => typeof chrome !== 'undefined' && !!chrome.identity?.launchWebAuthFlow;

/**
 * Continue with Google. `purpose`: 'signin'; 'create' (the box was ticked);
 * 'link' (add Google to the guest or account signed in here, keeping its ID);
 * 'prove' (show it is you again, before deleting). PKCE: a secret stays here,
 * only its hash goes out, and what comes back is useless without the secret.
 * On the website the page leaves for Google and comes back (googleReturn).
 */
export async function googleGo(purpose, { consented = false } = {}) {
  if (!googleReady()) throw new Error('Google sign-in is not switched on for this copy of Cadence.');
  const secret = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))));
  const redirectTo = chromeSignIn() ? chrome.identity.getRedirectURL('account') : new URL('/app', location.origin).href;
  let url;
  if (purpose === 'link') {
    if (app.S.account?.mode === 'guest') await syncDown();
    if (!app.cloud?.signedIn) throw new Error('Cadence cannot reach your week just now. Try again in a moment.');
    url = await app.cloud.linkUrl({ challenge, redirectTo });
  } else url = app.cloud.googleUrl({ challenge, redirectTo, hint: purpose === 'prove' ? app.S.account?.email || '' : '' });
  const pending = { purpose, secret, consented: !!consented, at: Date.now() };
  if (chromeSignIn()) {
    const back = await new Promise((resolve, reject) => chrome.identity.launchWebAuthFlow({ url, interactive: true }, (r) => {
      const err = chrome.runtime.lastError;
      if (err || !r) reject(new Error('Google sign-in was cancelled. Nothing changed.')); else resolve(r);
    }));
    return googleCame(back, pending);
  }
  try { sessionStorage.setItem(GOOGLE_SLOT, JSON.stringify(pending)); }
  catch { throw new Error('This browser would not keep the sign-in going. Try a normal window rather than a private one.'); }
  location.assign(url);
  return new Promise(() => {});              // the page is leaving
}

/** What Google's sign-in came back with: a code, or why not. */
async function googleCame(address, pending) {
  const u = new URL(address);
  const hash = new URLSearchParams(u.hash.replace(/^#/, ''));
  const get = (k) => u.searchParams.get(k) || hash.get(k) || '';
  const code = u.searchParams.get('code');
  if (!code) {
    const known = { identity_already_exists: 'That Google account already has its own Cadence account. Sign In with Google to use it.',
      email_exists: 'There is already a Cadence account with that Google email. Sign In to it instead.', manual_linking_disabled: 'Google cannot be added here yet. Use an email instead.' }[get('error_code')];
    throw new Error(known || (/denied|cancel/i.test(get('error') + get('error_description')) ? 'Google sign-in was cancelled. Nothing changed.' : `Google sign-in did not work. ${get('error_description') || 'Try again.'}`));
  }
  if (pending.purpose === 'link' || pending.purpose === 'prove') {
    const c = newCloud();
    await c.exchange(code, pending.secret);
    if (c.user()?.id !== app.S.account?.id) { await c.signOut(); throw new Error('Google signed in to a different Cadence account, so nothing changed.'); }
    await takeSession(c);
    if (pending.purpose === 'link' && app.S.account.mode === 'guest') return becomeAccount();
    return { done: true };
  }
  return enter((c) => c.exchange(code, pending.secret), { consented: pending.purpose === 'create' && pending.consented });
}

/** On the website, before anything else: the address Google came back to
    (?code= or an error), taken out of the address at once. null otherwise. */
function googleReturn() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error') && !/(^|[#&])error(_code)?=/.test(location.hash)) return null;
  let pending = null;
  try { pending = JSON.parse(sessionStorage.getItem(GOOGLE_SLOT) || 'null'); sessionStorage.removeItem(GOOGLE_SLOT); } catch { pending = null; }
  const address = location.href;
  const clean = new URL(location.href);
  for (const k of ['code', 'error', 'error_code', 'error_description', 'state']) clean.searchParams.delete(k);
  history.replaceState(history.state, '', clean.pathname + clean.search);
  return { address, pending };
}

/** Finishes the sign-in googleReturn found, and puts its outcome where the screens show it. */
async function finishGoogle({ address, pending }) {
  const say = (message) => { if (signedIn()) app.linkProblem = message; else app.signin = { step: pending?.purpose === 'create' ? 'create' : 'signin', error: message, errorFor: 'google' }; };
  if (!pending || Date.now() - pending.at > 10 * MIN) return say('That sign-in took too long, or was started somewhere else. Try again.');
  try {
    const r = await googleCame(address, pending);
    if (pending.purpose === 'prove') { app.view = 'delete'; app.stack = [{ view: 'account' }, { view: 'manage' }]; app.deleting = { step: 'confirm', way: 'google', proved: true, word: '' }; return; }
    if (pending.purpose === 'link') { app.linkProblem = r.became ? 'Your account is ready. Sign in with Google from now on.' : 'Google is connected.'; return; }
    app.signin = r.conflict ? { step: 'conflict' } : r.finish ? { step: 'finish' } : app.S.account?.name ? null : { step: 'name' };
  } catch (e) {
    if (pending.purpose === 'prove') { app.view = 'delete'; app.stack = [{ view: 'account' }, { view: 'manage' }]; app.deleting = { step: 'confirm', way: 'google', error: `Nothing was deleted. ${e.message}`, errorFor: 'proof' }; return; }
    say(e.message);
  }
}

// --------------------------------------------------------- proving who it is

/** A fresh session for the account signed in here takes over, so the
    database can see it was signed in to just now. */
async function takeSession(c) {
  const old = app.cloud.session;
  app.cloud.resume(c.session);
  await persist((st) => { st.cloud.session = c.session; }, { recalc: false, edit: false });
  if (old?.access_token && old.access_token !== c.session.access_token) createCloud({ url: CONFIG.supabaseUrl, anonKey: CONFIG.supabaseKey, session: old }).signOut().catch(() => {});
}
// The other connection must have signed in to this same account.
async function proven(c) {
  if (c.user()?.id !== app.S.account?.id) { await c.signOut(); throw new Error('That is a different account.'); }
  await takeSession(c);
  return true;
}
/** Before deleting: the account's password. */
export async function proveWithPassword(password) {
  const c = newCloud();
  try { await c.signInWithPassword(app.S.account?.email || '', password); }
  catch (e) { throw new Error(e.code === 'invalid_credentials' ? 'That password is not right.' : e.message); }
  return proven(c);
}
/** Before deleting, with no password: a code to the account's email... */
export async function sendProofCode() {
  if (!app.S.account?.email) throw new Error('This account has no email to send a code to.');
  await app.cloud.sendCode(app.S.account.email, '', { create: false });
}
/** ...and the code from it. */
export async function proveWithCode(code) {
  const c = newCloud();
  await c.verify(app.S.account?.email || '', String(code).replace(/\D/g, ''));
  return proven(c);
}

// ------------------------------------------------------------------ leaving

/**
 * Sign out. Never deletes anything anywhere (that is deleteAccount, on its
 * own screen). An account: what the account does not have yet is saved first,
 * or the person is told before anything is lost; then this browser forgets
 * the plan and the chats. A guest or a name-only week: it has no other way
 * in, so it is set aside here whole (lib/aside.js) and the start screen
 * offers it back. If that cannot be stored, nothing happens.
 */
export async function signOut({ force = false } = {}) {
  const mode = app.S.account?.mode;
  if (mode === 'cloud' && !force && app.cloud?.signedIn && unsaved()) {
    const saved = !planConflict() && await pushNow();
    if (!saved || unsaved()) throw Object.assign(new Error('Your latest changes could not be saved to your account.'), { unsaved: true });
  }
  if (mode === 'guest' || mode === 'local') {
    if (app.cloud?.signedIn && unsaved() && !planConflict()) await pushNow().catch(() => {});
    const { loadChats } = await import('../lib/chats.js');
    await setAside({ why: 'signout', state: await loadState(), chats: loadChats() });
  }
  if (mode === 'cloud') await dropAsides(app.S.account.id, 'choice');
  await forgetHere();
}

/** This browser forgets the person: the plan, the session (an account's ends;
    a guest's stays set aside), the Gmail sign-in, the usage ID, the hidden
    account, a waiting invite, the terms agreement and the chats. */
async function forgetHere() {
  clearTimeout(pushTimer);
  pushTimer = null;
  await queue(() => {});                  // let a save already under way finish
  if (app.S.account?.mode === 'cloud' && app.cloud?.signedIn) await app.cloud.signOut();
  else await app.cloud?.forget();
  const { resetState } = await import('../lib/store.js');
  app.S = await saveState(await resetState());
  gmail.drop();                           // the Gmail sign-in held in memory goes too
  await forgetUsage();                    // and this browser's anonymous usage counts, here and on the server
  // What else this browser kept for the person: the hidden account the
  // assistant and calendar links use (deleted on the server after 30 days
  // without use), an invite not yet used, and the terms agreement.
  anonymousTokens = null;
  for (const slot of ['cadence.assistant-session', 'cadence.pending-invite', 'cadence.consented-at']) {
    try { localStorage.removeItem(slot); } catch { /* nothing stored */ }
  }
  // And their chats with the assistant, which only ever lived here.
  const { clearChats } = await import('../lib/chats.js');
  clearChats();
  Object.assign(app, { agent: null, entry: null, deleting: null, stack: [], view: 'today', ob: null, signin: null });
  rebuildSync();
  render();
}

/**
 * Deletes the account (or the guest's data) signed in here, then everything
 * this browser holds for it, including what it set aside. Called only from the
 * deletion screen (views/manage.js) with the word typed; the database checks
 * the word, and for an account how recently it was signed in to, itself.
 * Saving is stopped first and the deletion runs in the same queue, so nothing
 * reaches the account while it goes. If the answer is lost, the account is
 * asked about before anything is said.
 */
export async function deleteAccount(word) {
  if (word !== 'DELETE') throw new Error('Type DELETE to confirm.');
  const a = app.S.account || {};
  if (keepsCopy(a) && a.id) {
    if (!app.cloud?.signedIn) throw new Error(a.mode === 'guest' ? 'Cadence cannot reach your guest week just now. Try again in a moment.' : 'Sign in again first. Cadence has to reach your account to delete it.');
    clearTimeout(pushTimer);
    pushTimer = null;
    await queue(async () => {
      try { await app.cloud.deleteAccount(word); }
      catch (e) {
        if (e.offline && (await app.cloud.exists()) === false) return;
        throw Object.assign(e, { again: /sign in again/i.test(e.message) });
      }
    });
  }
  await dropAsides(a.id);
  await forgetHere();
  if (a.mode === 'cloud') forgetHadAccount();
  app.signin = { step: 'deleted', was: a.mode };
  render();
}

// ------------------------------------------------------------ set aside

/** Weeks set aside in this browser (lib/aside.js), for the start screen and Manage account. */
export const setAsideWeeks = () => asides();

/** Opens a week set aside when its guest (or name-only plan) signed out, as it was. */
export async function resumeAside(id) {
  if (signedIn()) throw new Error('Sign out first.');
  const got = (await asides()).find((x) => x.id === id);
  if (!got || got.why !== 'signout') throw new Error('That week is no longer in this browser.');
  app.S = await saveState(normalize(structuredClone(got.state)));
  if (got.chats?.list) { const { saveChats } = await import('../lib/chats.js'); saveChats(got.chats); }
  await takeAside(id);
  if (app.cloud && keepsCopy(app.S.account)) app.cloud.resume(app.S.cloud?.session);
  keepStorage();
  rebuildSync();
  app.signin = null;
  render();
  startUsage();
  syncDown();
}

/** Adds a week set aside after a "which plan?" choice back into this one (lib/merge.js), and forgets it. Returns what was added. */
export async function bringBackAside(id) {
  const got = (await asides()).find((x) => x.id === id);
  if (!got) throw new Error('That week is no longer in this browser.');
  const { plan, added } = mergePlans(portable(app.S), portable(normalize(structuredClone(got.state))));
  await persist((st) => {
    const next = adopt(st, normalize(plan));
    for (const k of Object.keys(next)) if (!['account', 'cloud', 'sources', 'gmail', 'settings'].includes(k)) st[k] = next[k];
  });
  await takeAside(id);
  return added;
}

/** Forgets a week set aside, for good, from this browser. */
export const removeAside = (id) => takeAside(id);

// ------------------------------------------------------------------ sync
//
// One row per account holds the plan. Each device remembers which version of
// that row it last matched (cloud.seenAt), and from that every case can be
// told apart without trusting two devices' clocks to agree:
//
//   the account is unchanged, this device changed   save this device's plan
//   the account changed, this device did not        load the account's plan
//   both changed                                    ask; never choose silently
//
// Saving is conditional on the row still being the version last seen, so a
// tab left open all day cannot write its old plan over newer work.

const sameMoment = (a, b) => !!a && !!b && +new Date(a) === +new Date(b);

/** Has the plan been changed here since it last matched the account? */
const unsaved = () => !!app.S.editedAt && !sameMoment(app.S.editedAt, app.S.cloud?.seenAt);

/** True when this device holds changes its account does not have yet. */
export const hasUnsavedChanges = () => !DEMO && keepsCopy(app.S?.account) && unsaved();

// Everything that talks to the account's row runs one at a time, in order,
// and one page at a time: two open pages (two tabs, or a Canvas panel and the
// extension's own page) each deciding from their own copy of the plan raised
// false "changed in two places" questions, or took the account's plan over
// another page's unsaved change.
let chain = Promise.resolve();
const queue = (fn) => { const run = chain.then(() => withLock('cadence-sync', fn)); chain = run.catch(() => {}); return run; };
let lastLook = 0;

/** Bring this device and the account into step, whichever way that goes. */
export const syncDown = () => queue(() => settle());
// Save to the account now, in turn with any sync already running.
const pushNow = (opts = {}) => queue(() => settle({ ...opts, saving: true }));

let pushTimer = null;
/** Save to the account shortly after the last change, not on every keystroke. */
function pushSoon(delay = 1500) {
  if (DEMO || !app.cloud || planConflict() || !(app.cloud.signedIn || app.S?.account?.mode === 'guest')) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { pushTimer = null; pushNow(); }, delay);
}

/** Replace what is here with the account's plan. Connections made on this
    device stay. Unless `overUnsaved` (the student chose the account's plan),
    a change made here since the last match is never written over: the
    student is asked instead. Returns whether the account's plan was taken. */
async function adoptRemote(remote, { overUnsaved = false } = {}) {
  const at = new Date(remote.editedAt).toISOString();
  let taken = false;
  // What belongs to this device (its calendars and the events found in email,
  // the Gmail connection, keys, the account session) is taken from storage,
  // not from this page's memory: another page may have changed it since this
  // one loaded (a Disconnect, or an email event deleted on the website).
  app.S = await update((local) => {
    const changedHere = !!local.editedAt && !!local.cloud?.seenAt && !sameMoment(local.editedAt, local.cloud.seenAt);
    if (changedHere && !overUnsaved) { local.cloud.conflict = 'diverged'; return local; }
    taken = true;
    // The account's copy is checked like a stored one (store.js normalize):
    // one odd section would otherwise stop this device from opening.
    const st = { ...adopt(local, normalize(structuredClone(remote.data))), account: local.account, editedAt: at };
    Object.assign(st.cloud, { pulledAt: new Date().toISOString(), seenAt: at, error: null, conflict: false });
    recompute(st);
    return st;
  });
  // An Undo still on screen was made for the plan just replaced: pressing it
  // would put that plan back on every device.
  if (taken) document.dispatchEvent(new Event('cadence:edited'));
  else app.stack = [];
  updateBadge();
  render();
  return taken;
}

/** Write this device's plan to the account. False when the account moved first. */
async function save({ force = false, expect = null } = {}) {
  // The plan as stored, which every page on this device writes to, not this
  // page's copy; and which version is on its way, in case its answer is lost.
  const plan = await loadState();
  // Signed out (or in to another account) in another open page: this page's
  // session is not the stored account's, and saving would send the emptied
  // plan to it.
  if (!storedAccountIsMine(plan)) { await followStoredAccount(plan); return false; }
  const sent = plan.editedAt;
  const print = planPrint(portable(plan));
  app.S = await update((st) => { st.cloud.sentAt = sent || null; st.cloud.sentPrint = print; return st; });
  let at;
  try { at = await app.cloud.push(plan, { expect, force }); } catch (e) { if (e.changed) return false; throw e; }
  app.S = await update((st) => { Object.assign(st.cloud, { pushedAt: at, seenAt: at, error: null }); if (force) st.cloud.conflict = false; return st; });
  if (app.S.editedAt !== sent) pushSoon();      // changed again while that was on its way
  return true;
}

/** Brings this device and the account into step. If the account is where
    this device last saw it, local changes are saved. If it moved on and this
    device has no unsaved changes, the account's plan is taken. If both
    changed, nothing is overwritten: the student is asked which plan to keep.
    It looks again (up to three times) if someone saved in between. `force`
    saves this device's plan over the account's. */
async function settle({ force = false, saving = false } = {}) {
  if (DEMO || !app.cloud) return false;
  // Decided from the plan as stored, which every page on this device writes
  // to: this page's copy may be older than another page's change.
  app.S = await loadState();
  if (app.S.account?.mode === 'guest') {
    if (!app.cloud.signedIn) await ensureGuest();
    // A guest that gained an email or Google somewhere the answer never came back from.
    const u = app.cloud.user();
    if (u && !u.anonymous && u.id === app.S.account.id) await becomeAccount();
  }
  if (!app.cloud.signedIn) return false;
  if (!storedAccountIsMine(app.S)) { await followStoredAccount(app.S); return false; }
  if (planConflict() && !force) return false;
  lastLook = Date.now();
  try {
    if (force) return await save({ force: true });
    // The usual case when saving: nothing else has touched the account.
    if (saving && app.S.cloud?.seenAt && unsaved() && await save({ expect: app.S.cloud.seenAt })) return true;

    for (let round = 0; round < 3; round++) {
      // Signed out in another page meanwhile (save() found it): nothing more
      // is read from or written to the account, here or into this device.
      if (!app.cloud?.signedIn || !storedAccountIsMine(app.S)) return false;
      const seen = app.S.cloud?.seenAt || null;
      const head = await app.cloud.head();
      // The account holds what this device last sent, whose answer never came
      // back (the tab closed, the network dropped): that is this device's own
      // version, not another device's change, so nothing is asked. Its time
      // alone is not proof (two devices can save in the same millisecond), so
      // what the account holds is checked against what was sent.
      if (head && !sameMoment(head, seen) && sameMoment(head, app.S.cloud?.sentAt) && app.S.cloud?.sentPrint) {
        const there = await app.cloud.pull();
        if (there && sameMoment(there.editedAt, head) && planPrint(there.data) === app.S.cloud.sentPrint) {
          app.S = await update((st) => { st.cloud.seenAt = head; st.cloud.error = null; return st; });
          continue;
        }
      }
      if (!head || sameMoment(head, seen)) {
        // The account is empty, or exactly where this device left it.
        if (head && !unsaved()) {
          if (app.S.cloud.error) app.S = await update((st) => { st.cloud.error = null; return st; });
          return true;
        }
        if (await save({ expect: head ? seen : null })) return true;
        continue;                               // someone saved in between: look again
      }
      // The account holds a version this device has not seen. It is read
      // before anything is asked: saved by a newer Cadence, its plan may be
      // shaped in a way this one would misread, so it is neither taken nor
      // written over, and no "which plan?" is offered between the two.
      const remote = await app.cloud.pull();
      if (!remote) continue;
      if (Number(remote.data?.schema) > STATE_SCHEMA) {
        app.S = await update((st) => { st.cloud.error = 'A newer version of Cadence saved your plan. Reload this page, or update the extension, to keep syncing.'; return st; });
        render();
        return false;
      }
      if (seen && unsaved()) return await askWhich();
      // This device has never matched the account (it is from before versions
      // were tracked, or its first save never arrived). The newer plan used to
      // win, which threw away a whole plan without a word. Now one side is
      // taken only when the other is empty; with work on both, the student
      // is asked.
      if (!seen) {
        if (!hasSubstance(remote.data || {})) return await save({ force: true });
        if (hasSubstance(app.S)) return await askWhich('signin');
      }
      // A change saved here by another page while that was loading is caught
      // by adoptRemote, which looks at the plan as stored.
      return (await adoptRemote(remote)) || await askWhich();
    }
    return false;
  } catch (e) {
    app.S = await update((st) => { st.cloud.error = e.message; return st; });
    return false;
  }
}

/** Is the account stored on this device the one this page is signed in to? */
const storedAccountIsMine = (st) => keepsCopy(st.account) && !!st.account.id && st.account.id === app.cloud?.user()?.id;

/**
 * Another open page signed out, or signed in to another account: this page
 * lets go of the session it held (in memory only: the other page already
 * signed it out) and shows what is stored now.
 */
async function followStoredAccount(stored) {
  if (app.cloud?.signedIn && stored.account?.id !== app.cloud.user()?.id) await app.cloud.forget();
  // The other page's session, for the account (or guest) it signed in or became.
  if (app.cloud && keepsCopy(stored.account) && stored.cloud?.session?.refresh_token && stored.cloud.session.refresh_token !== app.cloud.session?.refresh_token) app.cloud.resume(stored.cloud.session);
  app.S = stored;
  rebuildSync();
  render();
}

/** Keeps this page in step when another open page signs out or in. */
function watchStoredAccount() {
  const check = async () => {
    const stored = await loadState();
    const was = app.S?.account || {}, now = stored.account || {};
    if ((was.mode || 'none') === (now.mode || 'none') && (was.id || null) === (now.id || null)) return;
    await followStoredAccount(stored);
  };
  window.addEventListener('storage', (e) => { if (e.key === stateKey()) check(); });
  if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && changes[stateKey()]) check(); });
}

/** Marks the plan as changed in two places (or, for a device that has never
    matched the account, as two plans meeting at sign-in) and shows the screen
    that asks which to keep. */
async function askWhich(kind = 'diverged') {
  app.S = await update((st) => { st.cloud.conflict = kind; return st; });
  app.stack = [];
  render();
  return false;
}

/**
 * Keep an open tab honest. A plan changed on another device is picked up when
 * this one comes back into view and once a minute while it stays there; a
 * save still waiting on its timer goes out when the tab is hidden.
 */
/**
 * A session for Cadence's server functions: the account's, when signed in
 * with an email, or else a hidden anonymous one (the database lets it do
 * nothing but be counted; see supabase/schema.sql).
 */
let anonymousTokens = null;
/** A token for Cadence's own server functions: the account's when signed in
    with email, otherwise an anonymous one for this browser. */
export function siteToken() {
  // A guest's own account, made first if it is not there yet.
  if (app.S?.account?.mode === 'guest' && app.cloud && !app.cloud.signedIn) return syncDown().then(() => app.cloud.token());
  if (app.cloud?.signedIn) return app.cloud.token();
  anonymousTokens ||= anonymousToken({ url: CONFIG.supabaseUrl, key: CONFIG.supabaseKey });
  return anonymousTokens();
}

/**
 * How this copy fetches a Canvas feed: the extension directly (it has host
 * permissions), the website through Cadence's server.
 */
function feedFetch() {
  if (!/^https?:$/.test(location.protocol) || !cloudConfigured()) return null;
  return feedThroughServer(new URL('/api/canvas-feed', location.origin).href, siteToken);
}

/** Cadence's server, for the website and the extension alike (Google Calendar links). */
function serverFetch() {
  if (!cloudConfigured()) return null;
  const base = /^https?:$/.test(location.protocol) ? location.origin : CONFIG.site?.domain ? `https://${CONFIG.site.domain}` : null;
  return base ? feedThroughServer(`${base}/api/canvas-feed`, siteToken) : null;
}

/**
 * The extension's background worker re-syncs calendars on a timer. An open
 * website tab does the same itself, once a minute checking whether they are
 * due (the setting under Calendars, every 20 minutes by default).
 */
function watchSources() {
  setInterval(() => {
    if (document.visibilityState !== 'visible' || !app.S?.profile?.onboarded || app.sourcesSyncing) return;
    if (sourcesStale()) refreshSources({ quiet: true });
  }, 60000);
}

/** Keeps the account current while the page is open: saves at once when the
    tab is hidden (in case it is closed), and looks for changes from other
    devices when it comes back (no more than once every 15 seconds). */
function watchAccount() {
  const look = () => {
    if (document.visibilityState !== 'visible' || planConflict() || !(app.cloud?.signedIn || app.S?.account?.mode === 'guest')) return;
    if (Date.now() - lastLook > 15000) syncDown();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { if (pushTimer) pushNow(); } else look();
  });
  window.addEventListener('focus', look);
  setInterval(look, 60000);
}

/** Inside Canvas, offers the name Canvas knows to the sign-in screen, so the student does not have to type it. */
async function offerCanvasName() {
  try {
    const me = await canvas.whoAmI();
    const name = me?.short_name || me?.name;
    if (name) { app.signin = { ...(app.signin || {}), canvasName: name }; render(); }
  } catch { /* the sign-in screen just asks for a name */ }
}

/** Inside Canvas, uses the name Canvas knows for the greeting. */
async function fetchName() {
  try {
    const me = await canvas.whoAmI();
    const name = me?.short_name || me?.name;
    if (name) await persist((st) => { st.profile.name = name; }, { recalc: false, edit: false });
  } catch { /* the greeting stays generic */ }
}

// Canvas is read again on open if the last sync was more than 20 minutes ago.
const shouldAutoSync = () => !app.S.lastSync || Date.now() - +new Date(app.S.lastSync) > 20 * MIN;

/**
 * The one way state changes. `edit` marks the change as something the person
 * did (as opposed to housekeeping), which is what sync compares between devices.
 */
export async function persist(mutator, { recalc = true, edit = true } = {}) {
  // An Undo still on screen that works by putting the whole plan back was
  // made for the plan as it stood before this change. It is withdrawn here,
  // because pressing it now would undo this change as well.
  if (edit) document.dispatchEvent(new Event('cadence:edited'));
  app.S = await update((st) => { mutator(st); if (edit) st.editedAt = new Date().toISOString(); if (recalc) recompute(st); return st; });
  // A student who has just finished setup starts being counted now, not at the next open.
  // Counted from signing in on, not from the end of setup, so someone who stops
  // during setup still counts as having used Cadence that day.
  if (!usageStarted && signedIn()) startUsage();
  else if (usageStarted) noteUsage(app.S, { demo: DEMO });
  updateBadge();
  render();
  if (edit) pushSoon();
}

/** The Undo for a change that is taken back by restoring the plan from just before it. */
export const undoTo = (snapshot) => ({ label: 'Undo', run: () => restore(snapshot), untilEdited: true });

/** Puts a whole earlier plan back (what Undo does after a bigger change),
    keeping the current sync details so the account is not confused. */
export async function restore(snapshot) {
  document.dispatchEvent(new Event('cadence:edited'));
  // The account session, the Gmail connection and the events found in email
  // belong to this device, not to the plan: an Undo or an assistant reply never
  // brings back an old one. Gmail's and the email events are read from
  // storage, so a second open page cannot undo a Disconnect made in another,
  // and an Undo cannot bring back an email event the student deleted.
  // Built inside the stored plan's lock (store.js update), so a change another
  // page saves at the same moment is not lost, and with the sync details as
  // stored, not as this page last saw them.
  app.S = await update((stored) => {
    const next = {
      // Who is signed in belongs to this browser, not to the plan: an Undo made
      // before a guest became an account must not make it a guest again.
      ...snapshot, account: stored.account, cloud: stored.cloud, gmail: stored.gmail,
      sources: { ...snapshot.sources, mail: stored.sources?.mail || snapshot.sources?.mail, forwarded: stored.sources?.forwarded || snapshot.sources?.forwarded },
      editedAt: new Date().toISOString()
    };
    // The plan was made around the email events the snapshot had; when they
    // have changed since, it is made again around the ones kept.
    if (JSON.stringify([next.sources.mail?.events || [], next.sources.forwarded?.events || []]) !== JSON.stringify([snapshot.sources?.mail?.events || [], snapshot.sources?.forwarded?.events || []])) recompute(next);
    return next;
  });
  updateBadge();
  render();
  pushSoon();
}

/** Inside Canvas, tells the page how many blocks are left today, for the badge on Cadence's button. */
function updateBadge() {
  if (!insideCanvas) return;
  const k = dateKey(new Date());
  const count = (app.S.plan?.sessions || []).filter((s) => !s.done && dateKey(new Date(s.start)) === k).length;
  window.parent.postMessage({ type: 'cadence:badge', count }, '*');
}

// ----------------------------------------------------------- computation

// Everything the plan has to work around: busy blocks, school hours, timed
// calendar events and activities at set times.
export const allBusy = (st = app.S) => busyFromState(st);
// Whether an assignment still needs time planned: open, not hidden, not too
// old, and due on a date (or added by the student, or picked to do first).
export const plannable = (t, st = app.S) => taskPlannable(t, st);

/** Estimates, ranking and the plan: homework, commitments and every calendar. */
export function recompute(st = app.S) {
  return recomputeState(st);
}

/** Every assignment with its priority, most urgent first, then soonest due. */
export function rankedTasks() {
  const byId = Object.fromEntries((app.S.ranked || []).map((r) => [r.id, r.priority]));
  return Object.values(app.S.tasks)
    .map((t) => ({ ...t, priority: byId[t.id] }))
    .sort((a, b) => ((b.priority?.score ?? -1) - (a.priority?.score ?? -1))
      || ((a.due ? +new Date(a.due) : Infinity) - (b.due ? +new Date(b.due) : Infinity)));
}

// A planned block by id, in the given state.
export const findSession = (st, id) => (st.plan?.sessions || []).find((s) => s.id === id);
// An activity by id.
export const commitmentById = (id) => (app.S.commitments || []).find((c) => c.id === id) || null;
// Whole minutes since a moment, never negative.
export const minutesSince = (iso) => Math.max(0, Math.round((Date.now() - +new Date(iso)) / MIN));

/** The blocks planned on day `k` (YYYY-MM-DD), earliest first. */
export function sessionsOn(k) {
  return (app.S.plan?.sessions || []).filter((s) => dateKey(new Date(s.start)) === k)
    .sort((a, b) => new Date(a.start) - new Date(b.start));
}

// The block whose timer is running, if any.
export const runningSession = () => (app.S.plan?.sessions || []).find((s) => s.startedAt && !s.done) || null;

/** The block to show as "now": the one running, else tonight's next one
    that has not ended (scheduler.js currentBlock). */
export const currentSession = () => currentBlock(app.S, new Date());

/** The first block planned after tonight, offered as a head start (scheduler.js nextDayBlock). */
export const nextFutureSession = () => nextDayBlock(app.S, new Date());

/** Homework as one ring: this week's planned homework blocks, done vs total. */
export function schoolWeek(now = new Date()) {
  const start = dateKey(weekStart(now)), end = dateKey(addDays(weekStart(now), 7));
  const blocks = (app.S.plan?.sessions || []).filter((s) => !s.commitmentId && dateKey(new Date(s.start)) >= start && dateKey(new Date(s.start)) < end);
  const total = blocks.reduce((a, s) => a + s.minutes, 0);
  const done = blocks.filter((s) => s.done).reduce((a, s) => a + s.minutes, 0);
  const today = blocks.filter((s) => !s.done && dateKey(new Date(s.start)) === dateKey(now)).length;
  return { total, done, pct: total ? done / total : 0, todayLeft: today, count: blocks.length, hasWork: blocks.length > 0 };
}

/** Everything on a given day, in order: blocks, fixed commitments, other calendar events, ad-hoc check-ins. */
export function dayAgenda(k) {
  const S = app.S;
  const day = new Date(`${k}T00:00:00`), end = addDays(day, 1);
  const items = [];
  for (const s of sessionsOn(k)) {
    items.push({ type: 'session', at: +new Date(s.start), end: +new Date(s.end), session: s, commitment: s.commitmentId ? commitmentById(s.commitmentId) : null });
  }
  for (const c of (S.commitments || []).filter((x) => !x.archived && isFixed(x) && x.schedule.days.includes(day.getDay()) && !x.skip?.[k])) {
    items.push({
      type: 'fixed', at: +atTime(day, c.schedule.start), end: +atTime(day, c.schedule.end), commitment: c,
      checkin: (S.checkins || []).find((x) => x.commitmentId === c.id && x.date === k) || null
    });
  }
  const external = [...(S.busy || []), ...sourceEvents(S), ...schoolBlocks(S, day, 2)];
  for (const b of external.filter((x) => x.source !== 'skip' && new Date(x.start) < end && new Date(x.end) > day)) {
    items.push({
      type: 'busy', at: +new Date(b.start), end: +new Date(b.end), title: b.title,
      source: b.source, allDay: !!b.allDay, url: b.url || null, calendarName: b.calendarName || '',
      id: b.id || null, mail: b.mail || null
    });
  }
  for (const ci of (S.checkins || []).filter((x) => x.date === k)) {
    const c = commitmentById(ci.commitmentId);
    if (!c || isFixed(c)) continue;
    if (items.some((i) => i.type === 'session' && i.session.commitmentId === c.id && i.session.done)) continue;
    items.push({ type: 'checkin', at: +new Date(ci.at), checkin: ci, commitment: c });
  }
  return items.sort((a, b) => a.at - b.at);
}

// ------------------------------------------------------------- check-ins

/**
 * Record a check-in: it fills the ring, settles the streak, marks the planned
 * block done, and (if shared) tells the crew. Returns what changed so the UI
 * can celebrate a closed ring.
 */
export async function checkIn(commitmentId, { minutes, feel = 'good', note = '', sessionId = null, date = new Date() } = {}) {
  const c = commitmentById(commitmentId);
  if (!c) return null;
  const before = weekProgress(c, app.S.checkins, date);
  const checkin = {
    id: uid('k'), commitmentId, date: dateKey(date), at: new Date().toISOString(),
    minutes: Math.max(5, Math.round(minutes || sessionMinutes(c))), feel, note: String(note || '').trim()
  };
  let settle = null;
  await persist((st) => {
    st.checkins.push(checkin);
    if (sessionId) {
      const s = findSession(st, sessionId);
      // Moved to when it happened (a block checked in before its time ends
      // now), so the next plan does not book work on top of it.
      if (s) { s.actualMin = checkin.minutes; settleBlock(s); Object.assign(s, { done: true, startedAt: null, doneAt: checkin.at }); }
    }
    settle = settleStreak(st, new Date());
  });
  const after = weekProgress(c, app.S.checkins, date);
  if (app.sync?.available) app.sync.share(checkin, c).then(() => { if (app.crew.loaded) loadCrew({ force: true }); }).catch(() => {});
  return { checkin, before, after, ringClosed: !before.met && after.met, streak: showUpStreak(app.S), settle };
}

/** Removes a check-in, and reopens the planned block it had closed. */
export async function undoCheckin(id) {
  await persist((st) => {
    const k = st.checkins.find((x) => x.id === id);
    st.checkins = st.checkins.filter((x) => x.id !== id);
    if (k) for (const s of st.plan?.sessions || []) if (s.commitmentId === k.commitmentId && s.doneAt === k.at) Object.assign(s, { done: false, actualMin: null, doneAt: null });
  });
}

/** Loads partners, clubs and nudges, and the feed of shared check-ins, once
    per page unless `force`. */
export async function loadCrew({ force = false } = {}) {
  const c = app.crew;
  if (!app.sync?.available || c.loading || (c.loaded && !force)) return;
  c.loading = true;
  if (!c.loaded) render();
  try {
    const [partners, clubs, nudges] = await Promise.all([
      app.sync.partners(), app.sync.clubs(), app.sync.nudges ? app.sync.nudges() : []
    ]);
    // The feed is asked for by these people and clubs (lib/sync.js).
    const feed = await app.sync.feed({ partnerIds: partners.map((p) => p.id), clubIds: clubs.map((c) => c.id) });
    Object.assign(c, { feed, partners, clubs, nudges, loaded: true, error: null });
  } catch (e) {
    c.error = e.message;
  } finally {
    c.loading = false;
    render();
  }
}

// ------------------------------------------------------------------ canvas

/** Reads the student's courses and assignments from Canvas (inside Canvas
    only), adds new ones and updates changed ones. A changed description
    means the guide is fetched again. Unless `quiet`, the toast says how many
    came in. */
export async function syncCanvas({ quiet = false } = {}) {
  if (app.syncing || !insideCanvas) return null;
  const { toast } = await import('./ui.js');
  app.syncing = true; render();
  try {
    // The Canvas site this panel is on, as the browser reports it. The page's
    // own scripts can answer this frame's questions too, so the address it
    // was told (app.ctx) is not what is saved or what links are checked by.
    const host = canvasHere();
    app.courses = await canvas.listCourses();
    const nameById = Object.fromEntries(app.courses.map((c) => [c.id, c.name]));
    const daysAhead = (app.S.settings.lookaheadDays ?? 14) + 16;
    const span = { from: Date.now() - 30 * DAY, to: Date.now() + daysAhead * DAY };
    const items = await canvas.fetchPlannerItems({ daysBack: 30, daysAhead });
    const fetched = items.map((i) => canvas.taskFromPlannerItem(i, nameById)).filter(Boolean);
    // Four courses at a time: one after another made a first sync take long
    // enough to look like nothing had been found.
    const mine = app.courses.filter((x) => /student/i.test(x.role)).slice(0, 10);
    const swept = [];
    for (let i = 0; i < mine.length; i += 4) {
      const batch = await Promise.all(mine.slice(i, i + 4).map((c) => canvas.fetchCourseAssignments(c.id)
        .then((list) => { swept.push({ id: c.id, assignments: list }); return list.map((a) => canvas.taskFromAssignment(a, c)).filter(Boolean); })
        .catch(() => [])));                       // one locked course shouldn't fail the sync
      for (const list of batch) fetched.push(...list);
    }
    let added = 0;
    await persist((st) => {
      st.courses = app.courses;
      if (host) st.settings.canvasHost = host;
      // Dismissed in the Canvas planner: not added back by the course list.
      const { dismissed } = canvas.goneFromCanvas({}, { planner: { items } });
      for (const t of fetched) {
        if (dismissed.has(t.id)) continue;
        // Saved under its old key (a quiz or discussion by its own id): moved
        // to the new one with everything the student did on it, or, if both
        // are there, the twin is folded in and removed.
        if (t.legacyId && st.tasks[t.legacyId]) rekeyTask(st, t.legacyId, t.id);
        const { legacyId, ...fresh } = t;
        fresh.url = canvas.onCanvas(t.url, host);
        const prev = st.tasks[t.id];
        if (!prev) { st.tasks[t.id] = fresh; if (t.status !== 'done') added++; continue; }
        if (t.description && prev.description && t.description !== prev.description) { prev.guideData = null; prev.guideAI = null; }
        Object.assign(prev, { title: t.title, due: t.due, points: t.points, url: fresh.url, description: t.description || prev.description, courseName: t.courseName || prev.courseName });
        if (t.status === 'done' && prev.status !== 'done') { prev.status = 'done'; prev.completedAt = t.completedAt || new Date().toISOString(); }
      }
      // Deleted, unpublished or dismissed in Canvas, as far as complete lists
      // show: removed, unless the student did something with it.
      const { gone } = canvas.goneFromCanvas(st.tasks, { planner: { items, ...span }, courses: swept });
      for (const id of gone) if (untouched(st, st.tasks[id])) delete st.tasks[id];
      st.lastSync = new Date().toISOString();
    });
    if (!quiet) toast(added ? `Added ${added} new assignment${added === 1 ? '' : 's'} from Canvas` : "You're caught up with Canvas");
    refineWithAI();
    return { ok: true, added };
  } catch (e) {
    if (!quiet) toast(e.message || "Couldn't reach Canvas just now");
    return { ok: false, error: e.message || "Couldn't reach Canvas just now" };
  } finally {
    app.syncing = false; render();
  }
}

/**
 * Moves a task saved under one id to another, with its progress: its logged
 * times and its blocks follow it. When the other id is already taken (both
 * copies were saved), the one the student did something with is kept and
 * the two are folded into one: finished if either is, the estimate the
 * student set, and the blocks of both.
 */
export function rekeyTask(st, from, to) {
  const old = st.tasks[from];
  if (!old || from === to) return;
  const kept = st.tasks[to];
  const touched = (t) => !!(t.userEstimateMin || t.actualMin || t.pinned || t.status !== 'todo');
  const base = kept && !touched(old) ? kept : { ...(kept || {}), ...old };
  st.tasks[to] = {
    ...base, id: to,
    status: [old.status, kept?.status].includes('done') ? 'done' : base.status,
    userEstimateMin: old.userEstimateMin || kept?.userEstimateMin || base.userEstimateMin || null
  };
  delete st.tasks[from];
  for (const l of st.logs || []) if (l.taskId === from) l.taskId = to;
  for (const s of st.plan?.sessions || []) if (s.taskId === from) s.taskId = to;
  if (st.dismissed?.[from]) { st.dismissed[to] = true; delete st.dismissed[from]; }
}

/** With the student's own key, asks the model for better estimates of
    assignments that have instructions and no estimate of their own yet. */
export async function refineWithAI() {
  if (!ai.aiAvailable(app.S.settings)) return;
  const targets = Object.values(app.S.tasks).filter((t) => plannable(t) && !t.userEstimateMin && !t.aiEstimatedAt && t.description);
  if (!targets.length) return;
  try {
    const byId = await ai.refineEstimates(app.S.settings, targets, { notes: learnedNotes() });
    await persist((st) => {
      for (const [id, r] of Object.entries(byId)) {
        const t = st.tasks[id];
        if (!t) continue;
        Object.assign(t, { aiEstimateMin: r.minutes, category: r.category || t.category, estimateWhy: [r.reason], steps: r.steps || t.steps, aiEstimatedAt: new Date().toISOString() });
      }
    });
  } catch { /* heuristics already cover it */ }
}

/** What the estimator learned about this student's speed, as a short note for the model. */
export function learnedNotes() {
  return Object.entries(app.S.model?.biases || {})
    .filter(([k, v]) => v.n >= 2 && k.startsWith('any::'))
    .map(([k, v]) => `${k.split('::')[1]}: takes ${Math.round(v.factor * 100)}% of a typical estimate`)
    .join('; ');
}

// ------------------------------------------------------- calendar sources

const CALENDARS = ['google', 'googleFeed', 'outlookFeed', 'icloudFeed'];

/**
 * The three things Cadence reads by itself, for the header's Sync button and
 * the card on Today: Canvas (read by the extension inside Canvas, or the feed
 * link), a calendar (Google, or a Google, Outlook or iCloud link) and email
 * (Gmail, read by the extension, with the website showing the extension's
 * copy; or email forwarded to the student's Cadence address, once some has come).
 * Each is {on, at, error}: connected, when it last synced, what went wrong.
 */
export function connections(st = app.S) {
  const src = st?.sources || {};
  const cal = CALENDARS.filter((id) => src[id]?.enabled);
  return {
    canvas: insideCanvas ? { on: true, at: st?.lastSync || null, error: null }
      : { on: !!src.canvasFeed?.enabled, at: src.canvasFeed?.lastSync || null, error: src.canvasFeed?.error || null },
    calendar: { on: cal.length > 0, at: cal.map((id) => src[id].lastSync).filter(Boolean).sort().at(-1) || null, error: cal.map((id) => src[id].error).find(Boolean) || null },
    email: {
      on: !!(src.mail?.enabled || (src.forwarded?.enabled && src.forwarded.lastMailAt)),
      at: [src.mail?.lastSync, src.forwarded?.lastSync].filter(Boolean).sort().at(-1) || null,
      error: src.mail?.error || src.forwarded?.error || null
    }
  };
}

/** Is anything being read right now (for the Sync button's turning arrows)? */
export const syncBusy = () => !!(app.syncingAll || app.syncing || app.sourcesSyncing || app.mailRunning);

/**
 * The header's Sync button: Canvas, the calendars and email, read again now,
 * then one line saying how it went. With nothing connected yet it opens the
 * Calendars screen instead, where each one is connected.
 */
export async function syncEverything() {
  const { toast } = await import('./ui.js');
  if (DEMO) { toast('In your own Cadence, this reads Canvas, your calendar and your email again.'); return; }
  const c = connections();
  if (!c.canvas.on && !c.calendar.on && !c.email.on) { push('calendars'); return; }
  if (syncBusy()) return;
  app.syncingAll = true;
  render();
  const failed = [];
  let added = 0;
  const fail = (what) => (e) => { failed.push(`${what}: ${e?.message || 'it could not be reached'}`); };
  try {
    await Promise.all([
      insideCanvas ? syncCanvas({ quiet: true }).then((r) => { if (r && !r.ok) failed.push(`Canvas: ${r.error}`); added = r?.added || 0; }, fail('Canvas')) : null,
      refreshSources({ quiet: true }).then((res) => {
        for (const [id, r] of Object.entries(res || {})) if (!r.ok) failed.push(`${SOURCE_META[id]?.short || 'A calendar'}: ${r.error}`);
      }, fail('Calendars')),
      mailReady() ? refreshMail({ quiet: true }).catch(fail('Email'))
        : (app.S.sources?.mail?.enabled && !inExtension()) ? import('./mailbridge.js').then((b) => b.syncFromExtension()).catch(fail('Email')) : null,
      app.S.sources?.forwarded?.enabled ? import('./forwarding.js').then((f) => f.loadForwarding()).catch(fail('Email')) : null
    ]);
  } finally {
    app.syncingAll = false;
    render();
  }
  const names = [c.canvas.on && 'Canvas', c.calendar.on && 'your calendar', c.email.on && 'your email'].filter(Boolean);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0];
  toast(failed.length ? `Synced, except ${failed[0]}`
    : added ? `Added ${added} new assignment${added === 1 ? '' : 's'} from Canvas`
      : `You're caught up with ${list}`);
}

/**
 * Pull every connected calendar, cache what came back, and re-plan around it.
 * Failures are per-source: a dead Canvas feed never stops Google from syncing,
 * and the last good data stays on screen either way.
 */
export async function refreshSources({ only = null, quiet = false } = {}) {
  const enabled = Object.entries(app.S.sources || {}).filter(([id, s]) => isCalendar(id) && (s.enabled || id === only));
  if (!enabled.length) return null;

  app.sourcesSyncing = true;
  render();
  const { toast } = await import('./ui.js');
  try {
    // Connected calendars belong to this device and are not part of what is
    // saved to the account, so refreshing them is not an edit. A refresh that
    // runs by itself (quiet) never opens Google's sign-in window.
    const results = await runAll(app.S, {
      interactive: !quiet,
      feedFetch: feedFetch(),
      serverFetch: serverFetch()
    }, { only });

    await persist((st) => {
      applyResults(st, results);
      st.autoSync.lastRun = new Date().toISOString();
    }, { edit: false });

    if (app.S.sources?.google?.push) await pushGoogleBlocks({ quiet: true });

    const failed = Object.entries(results).filter(([, r]) => !r.ok);
    const good = Object.entries(results).filter(([, r]) => r.ok);
    if (!quiet) {
      if (failed.length && !good.length) toast(`${SOURCE_META[failed[0][0]]?.short || 'Sync'}: ${failed[0][1].error}`);
      else if (failed.length) toast(`Synced, but ${SOURCE_META[failed[0][0]]?.short} failed: ${failed[0][1].error}`);
      else {
        const n = good.reduce((a, [, r]) => a + (r.events?.length || 0) + (r.assignments?.length || 0), 0);
        toast(n ? `Calendars up to date, ${n} items` : 'Calendars up to date');
      }
    }
    return results;
  } finally {
    app.sourcesSyncing = false;
    render();
  }
}

/**
 * Push opted-in blocks to Google Calendar. Safe to call often: it reconciles
 * against what Cadence wrote before rather than creating duplicates.
 */
/** What a push to Google Calendar says when it is done: what went wrong if
    anything did (a block it could not take off is not "already matches"),
    else what changed. */
export function pushSummary(res) {
  if (res.errors?.length) return `Couldn't update Google Calendar: ${res.errors[0]}`;
  const changed = res.created + res.updated + res.deleted;
  return changed
    ? `Google Calendar updated: ${[res.created && `${res.created} added`, res.updated && `${res.updated} moved`, res.deleted && `${res.deleted} removed`].filter(Boolean).join(', ')}`
    : 'Google Calendar already matches your plan';
}

/** Writes the opted-in blocks to Google Calendar (lib/sources/sources.js pushGoogle), records the outcome in the plan, and, unless `quiet`, says what changed or what went wrong. */
export async function pushGoogleBlocks({ quiet = false } = {}) {
  const g = app.S.sources?.google;
  if (!g?.enabled || !g.push) return null;
  const { toast } = await import('./ui.js');
  try {
    const res = await pushGoogle(app.S, { interactive: !quiet });
    if (!res) return null;
    await persist((st) => {
      st.sources.google.pushed = res.map;
      st.sources.google.lastPush = new Date().toISOString();
      st.sources.google.pushError = res.errors[0] || null;
    }, { recalc: false, edit: false });
    if (!quiet) toast(pushSummary(res));
    return res;
  } catch (e) {
    await persist((st) => { st.sources.google.pushError = e.message; }, { recalc: false, edit: false });
    if (!quiet) toast(`Couldn't update Google Calendar: ${e.message}`);
    return null;
  }
}

// True when automatic sync is on and the sources are due to be checked again.
// ---------------------------------------------------------- email events
//
// With Gmail connected under Calendars and "Add events from email
// automatically" on, the extension reads the recent inbox and adds the events
// it finds (lib/mailEvents.js). It runs only while a Cadence page is open:
// Google's sign-in is held in this page's memory, and Chrome's on-device AI
// cannot run in the background worker. Nothing it reads or finds leaves this
// browser. The website shows the same events by asking the extension
// (mailbridge.js), and never reads email itself.

const MAIL_EVERY = 30 * MIN;
let mailTimer = null;

/** Is this the extension (which has its own storage), rather than the website? */
export const inExtension = () => typeof chrome !== 'undefined' && !!chrome?.storage?.local;

/** Can this page read email for events: the extension, not the demo, signed in, Gmail connected and the switch on? */
export const mailReady = (st = app.S) => !DEMO && gmail.available() && signedIn() && !!st?.gmail?.enabled && !!st?.sources?.mail?.enabled;

/** Is a reading due: never tried, or last tried more than 30 minutes ago? */
const mailDue = () => { const t = app.S?.sources?.mail?.lastTry; return !t || Date.now() - +new Date(t) > MAIL_EVERY; };

/**
 * Read the inbox now and then while this page is open: when it is shown, and
 * every 30 minutes while it stays visible. Started once per page.
 */
export function watchMail() {
  if (mailTimer || DEMO || !gmail.available()) return;
  const tick = () => { if (document.visibilityState === 'visible' && mailReady() && mailDue()) refreshMail({ quiet: true }); };
  mailTimer = setInterval(tick, MIN);
  document.addEventListener('visibilitychange', tick);
  window.addEventListener('pagehide', () => {
    clearInterval(mailTimer);
    mailTimer = null;
    document.removeEventListener('visibilitychange', tick);
  }, { once: true });
  tick();
}

/**
 * Read the inbox and fold in the events found. A quiet run (on its own) never
 * opens Google's sign-in window and shows no message. One page reads at a
 * time: each takes a lease in storage (sources.mail.scanStartedAt), and a page
 * that finds a lease taken in the last few minutes leaves the reading to the
 * page that holds it. Returns what changed, or null.
 */
export async function refreshMail({ quiet = true } = {}) {
  if (!mailReady() || app.mailRunning) return null;
  app.mailRunning = true;
  render();
  try {
    const run = () => readMailNow({ quiet });
    // Web Locks keep two of this extension's pages from even trying at once; the lease is what counts where locks are not shared.
    return navigator.locks?.request
      ? await navigator.locks.request('cadence-mail-scan', { ifAvailable: true }, (lock) => (lock ? run() : null))
      : await run();
  } finally {
    app.mailRunning = false;
    render();
  }
}

/** The reading itself, once refreshMail() has made sure no other is running here. */
async function readMailNow({ quiet }) {
  const { toast, plural } = await import('./ui.js');
  const now = new Date();
  let claimed = false;
  await persist((st) => {
    const m = st.sources?.mail;
    if (!m?.enabled || !st.gmail?.enabled || leaseHeld(m, now)) return;
    m.scanStartedAt = now.toISOString();
    claimed = true;
  }, { recalc: false, edit: false });
  if (!claimed) {
    if (!quiet) toast('Cadence is already checking your email in another tab.');
    return null;
  }
  const account = app.S.gmail.email;
  const order = dateOrder();
  try {
    const clientId = clientIdFor(app.S.sources.google);
    let token;
    try {
      if (!clientId) throw new Error('No client ID');
      token = await gmail.freshToken(account, clientId, { interactive: !quiet });
    } catch {
      throw Object.assign(new Error('Gmail needs your approval again.'), { code: 401 });
    }
    const nano = (await nanoState()) === 'available';
    const { messages } = await gmail.readInbox(token, { account, skip: alreadyRead(app.S.sources.mail, { nano }), now });
    const found = await findEvents(messages, { now, engine: nano ? 'nano' : 'rules', order, school: app.S.school });
    let merged = null;
    await persist((st) => {
      const m = st.sources?.mail;
      if (!m) return;
      // Disconnected, switched off, or connected to another address while
      // reading: nothing read is kept.
      if (!m.enabled || !st.gmail?.enabled || String(st.gmail.email || '').toLowerCase() !== String(account || '').toLowerCase()) { m.scanStartedAt = null; return; }
      merged = applyFound(m, found, { now, order });
    }, { edit: false });
    if (!quiet) {
      const added = merged ? merged.added + merged.replaced : 0;
      toast(!merged ? 'Gmail was disconnected while Cadence was reading it, so nothing was added.'
        : added ? `Found ${plural(added, 'event')} in your email`
          : merged.removed ? `Removed ${plural(merged.removed, 'cancelled event')} from your calendar`
            : 'No new events in your email');
    }
    return merged;
  } catch (e) {
    const message = mailProblem(e);
    if (e?.code === 401 || e?.code === 403) gmail.drop();
    await persist((st) => {
      const m = st.sources?.mail;
      if (!m) return;
      m.scanStartedAt = null;
      m.lastTry = now.toISOString();
      m.error = message;
    }, { recalc: false, edit: false });
    if (!quiet) toast(message);
    return null;
  }
}

/** What went wrong, as the student should hear it. */
function mailProblem(e) {
  if (e?.code === 401 || e?.code === 403) return 'Gmail needs your approval again. Choose Check email now to give it.';
  if (/could not be reached|took too long/i.test(String(e?.message || ''))) return 'Gmail could not be reached. Cadence will try again in a while.';
  return 'Cadence could not read your email this time. It will try again in a while.';
}

/**
 * Delete an event found in email, so it is not added again. On the website
 * the extension owns these events, so the extension is asked to delete it
 * (mailbridge.js). Returns the deleted event, or null.
 */
export async function deleteMailEvent(id) {
  const fw = await import('./forwarding.js');
  if (fw.isForwarded(id)) return fw.hideForwarded(id, true);
  if (!inExtension()) return (await import('./mailbridge.js')).dismissInExtension(id);
  let gone = null;
  await persist((st) => { if (st.sources?.mail) gone = deleteEvent(st.sources.mail, id, new Date()); }, { edit: false });
  return gone;
}

/** Take back the deletion of an email event, while that is still allowed. Returns {ok, why}. */
export async function undoMailEvent(id) {
  const fw = await import('./forwarding.js');
  if (fw.isForwarded(id)) return (await fw.hideForwarded(id, false)) ? { ok: true } : { ok: false, why: 'unreachable' };
  if (!inExtension()) return (await import('./mailbridge.js')).restoreInExtension(id);
  let result = { ok: false, why: 'gone' };
  await persist((st) => { if (st.sources?.mail) result = undoDelete(st.sources.mail, id, new Date(), { order: dateOrder() }); }, { edit: false });
  return result;
}

// Is automatic sync on and due: has it been longer than the interval since the sources were last read?
export const sourcesStale = () => {
  const { enabled, everyMinutes, lastRun } = app.S.autoSync || {};
  if (!enabled) return false;
  return !lastRun || Date.now() - +new Date(lastRun) > (everyMinutes || 20) * MIN;
};
