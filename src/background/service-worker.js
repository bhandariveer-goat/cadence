// Background worker: reminders and the toolbar button.
//
// The panel owns all the planning logic; this file only makes sure a plan that
// was made yesterday still pokes her at 4:15pm today, even with Canvas closed.

import { loadState, update } from '../lib/store.js';
import { MIN } from '../lib/util.js';
import { runAll, applyResults, pushGoogle } from '../lib/sources/sources.js';
import { recomputeState } from '../lib/replanner.js';
import { CONFIG } from '../config.js';
import { answerSite, siteOrigin, readSiteMessage } from '../lib/mailShare.js';

// Only Cadence's own pages and this worker read its storage (the student's
// sign-in and calendar links are in it), not the script it adds to Canvas
// pages, which never needs it. A Chrome without this setting leaves it as it was.
try { chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch?.(() => {}); } catch { /* older Chrome */ }

const PREFIX = 'cadence:session:';
// A snoozed reminder has its own alarm: the plan's reminders are cleared and
// set again on every save, and a snooze set with them was lost.
const SNOOZE = 'cadence:snooze:';
const DAILY = 'cadence:daily';
const SYNC = 'cadence:autosync';

/** The note about today's plan, at 3:30pm each day. When the browser
    starts it is set only if missing: Chrome may drop alarms when it
    restarts, and one it kept may be due to fire now. */
async function armDaily({ ifMissing = false } = {}) {
  if (ifMissing && (await chrome.alarms.getAll()).some((a) => a.name === DAILY)) return;
  chrome.alarms.create(DAILY, { periodInMinutes: 60 * 24, when: nextAt(15, 30) });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await armDaily();
  await armAutoSync();
  await syncReminders();
  // A first install opens a page that says where Cadence lives (the button on
  // Canvas pages), so an install from the store does not land on nothing.
  if (details?.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('src/panel/panel.html?standalone=1&welcome=1') });
});
chrome.runtime.onStartup.addListener(async () => { await armDaily({ ifMissing: true }); await armAutoSync(); await syncReminders(); });

/** Polling, not webhooks: there's no server to receive a push. */
async function armAutoSync() {
  const state = await loadState();
  const every = Math.max(15, state.autoSync?.everyMinutes ?? 20);
  if (state.autoSync?.enabled === false) return chrome.alarms.clear(SYNC);
  chrome.alarms.create(SYNC, { periodInMinutes: every, delayInMinutes: 1 });
}

/**
 * Fetch every connected calendar and re-plan around whatever came back.
 * Runs headless, so it uses the shared replanner rather than the panel.
 */
async function autoSync() {
  const state = await loadState();
  if (!state.profile?.onboarded) return;
  // Events found in email are not a calendar: they are read by an open
  // Cadence page, never here (lib/mailEvents.js).
  const enabled = Object.entries(state.sources || {}).some(([id, s]) => id !== 'mail' && id !== 'forwarded' && s?.enabled);
  if (!enabled) return;
  try {
    // No one is watching here, so Google is never asked to show its sign-in
    // window: if the quiet renewal fails, the panel shows the error instead.
    const results = await runAll(state, { interactive: false });
    // Folded into the plan as it is stored at this moment, inside its lock
    // (store.js update): read, changed and written back with nothing between,
    // so a change made in an open panel meanwhile is not written over.
    const fresh = await update((st) => {
      applyResults(st, results);
      st.autoSync.lastRun = new Date().toISOString();
      recomputeState(st);
      return st;
    });

    // Mirror opted-in blocks, if the student turned that on.
    if (fresh.sources?.google?.push) {
      try {
        const push = await pushGoogle(fresh, { interactive: false });
        if (push) await update((st) => {
          st.sources.google.pushed = push.map;
          st.sources.google.lastPush = new Date().toISOString();
          st.sources.google.pushError = push.errors[0] || null;
          return st;
        });
      } catch (e) {
        await update((st) => { st.sources.google.pushError = String(e.message || e); return st; });
      }
    }
  } catch (e) {
    // Never let a sync failure take down the worker; the panel shows the error.
    await update((st) => { st.autoSync.lastError = String(e.message || e); return st; });
  }
}

/** The next time the clock reads hour:minute, today or tomorrow, in milliseconds. */
function nextAt(hour, minute) {
  const d = new Date();
  d.setHours(hour, minute, 0, 0);
  if (d < new Date()) d.setDate(d.getDate() + 1);
  return +d;
}

/** Is this address a Canvas site Cadence runs on (https, as manifest.json
    says)? Judged by the site's name alone, so a page elsewhere whose address
    merely mentions instructure.com does not count. */
export function isCanvasPage(url) {
  let u;
  try { u = new URL(String(url || '')); } catch { return false; }
  const host = u.hostname.toLowerCase();
  return u.protocol === 'https:' && ['instructure.com', 'canvaslms.com'].some((d) => host === d || host.endsWith(`.${d}`));
}

// Toolbar click: open Cadence on the active Canvas tab, or in its own tab.
chrome.action.onClicked.addListener(async (tab) => {
  if (tab?.id && isCanvasPage(tab.url)) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'cadence:open' });
      return;
    } catch { /* content script not present: fall through */ }
  }
  chrome.tabs.create({ url: chrome.runtime.getURL('src/panel/panel.html?standalone=1') });
});

// The Cadence website, open in this same browser, asking for the events found
// in email (src/panel/mailbridge.js). Only that site can send these
// (manifest.json externally_connectable), and the origin is checked again
// here, with the message itself, before anything is read (lib/mailShare.js).
// Anything else gets no answer at all.
chrome.runtime.onMessageExternal.addListener((msg, sender, respond) => {
  const origin = siteOrigin(CONFIG.site?.domain);
  if (!origin || sender?.origin !== origin || !readSiteMessage(msg)) return false;
  answerSite(msg, sender, { origin, version: chrome.runtime.getManifest().version, loadState, update, recompute: recomputeState })
    .then((reply) => respond(reply || { ok: false }), () => respond({ ok: false }));
  return true;                                  // the answer comes later
});

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (msg?.type === 'cadence:sync-reminders') {
    syncReminders().then(() => respond({ ok: true }));
    return true;                                  // async response
  }
  if (msg?.type === 'cadence:autosync') {
    autoSync().then(() => respond({ ok: true }));
    return true;
  }
  if (msg?.type === 'cadence:arm-autosync') {
    armAutoSync().then(() => respond({ ok: true }));
    return true;
  }
  return false;
});

/** Rebuild the alarm set from whatever the current plan says. */
export async function syncReminders() {
  const state = await loadState();
  const existing = await chrome.alarms.getAll();
  await Promise.all(existing.filter((a) => a.name.startsWith(PREFIX)).map((a) => chrome.alarms.clear(a.name)));
  if (!state.settings.remindersEnabled) return;

  const lead = (state.settings.remindLeadMin ?? 5) * MIN;
  const upcoming = (state.plan?.sessions || [])
    .filter((s) => !s.done && +new Date(s.start) - lead > Date.now())
    .sort((a, b) => new Date(a.start) - new Date(b.start))
    .slice(0, 20);                                // Chrome caps active alarms

  for (const s of upcoming) {
    chrome.alarms.create(PREFIX + s.id, { when: +new Date(s.start) - lead });
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === SYNC) return autoSync();
  if (alarm.name === DAILY) return dailyNudge();
  const prefix = [PREFIX, SNOOZE].find((p) => alarm.name.startsWith(p));
  if (!prefix) return;

  const state = await loadState();
  const session = (state.plan?.sessions || []).find((s) => prefix + s.id === alarm.name);
  // Nothing to say about a block that is done, gone from the plan, or started.
  if (!session || session.done || session.startedAt) return;

  // The same notification either way, so its buttons answer for this block.
  notify(PREFIX + session.id, {
    title: `Time to start: ${session.title}`,
    message: `${session.courseName || 'Work block'} · ${session.minutes} min`
      + (session.parts > 1 ? ` · part ${session.part} of ${session.parts}` : ''),
    buttons: [{ title: 'Started' }, { title: 'Snooze 15m' }]
  });
});

/** The morning notification: how much work is planned today, if there is any. */
function dailyNudge() {
  loadState().then((state) => {
    const today = new Date().toDateString();
    const mins = (state.plan?.sessions || [])
      .filter((s) => !s.done && new Date(s.start).toDateString() === today)
      .reduce((a, s) => a + s.minutes, 0);
    if (!mins) return;
    const h = Math.floor(mins / 60), m = mins % 60;
    notify('cadence:today', {
      title: "Today's plan is ready",
      message: `${h ? `${h}h ` : ''}${m ? `${m}m` : ''} of work, broken into blocks. Open Cadence to see the order.`
    });
  });
}

/** Shows a notification with Cadence's icon. */
function notify(id, opts) {
  chrome.notifications.create(id, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icons/icon128.png'),
    priority: 1,
    ...opts
  });
}

chrome.notifications.onButtonClicked.addListener(async (id, idx) => {
  chrome.notifications.clear(id);
  if (!id.startsWith(PREFIX)) return;
  const sessionId = id.slice(PREFIX.length);

  if (idx === 1) {                                 // Snooze
    chrome.alarms.create(SNOOZE + sessionId, { when: Date.now() + 15 * MIN });
    return;
  }
  await update((state) => {                        // Started -> mark in progress
    const s = (state.plan?.sessions || []).find((x) => x.id === sessionId);
    if (s) {
      s.startedAt = new Date().toISOString();
      const t = state.tasks[s.taskId];
      if (t && t.status === 'todo') t.status = 'in_progress';
      // A change the student made, like one made in the panel: it goes to the
      // account with the next save, instead of being undone by the next sync.
      state.editedAt = new Date().toISOString();
    }
    return state;
  });
});

chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  chrome.tabs.create({ url: chrome.runtime.getURL('src/panel/panel.html?standalone=1') });
});

// Any change to the stored plan re-arms the alarms.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['cadence.state.v1']) syncReminders();
});
