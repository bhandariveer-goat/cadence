// Email forwarding, the app's side: the student's own Cadence address, the
// code their email provider sends to confirm it, and the events found in the
// mail forwarded to it (lib/forwarded.js finds them on Cadence's server).
//
// The events are fetched from the account's database and kept under
// sources.forwarded, which, like everything under sources, belongs to this
// device and is never copied into the account's saved plan (cloud.js
// portable()). They are drawn like the events the extension finds in Gmail.

import { app, persist, render, DEMO } from './core.js';
import { merge } from '../lib/mailEvents.js';
import { isConfirmLink } from '../lib/forwarded.js';

const EVERY = 10 * 60 * 1000;     // look for new events this often while a page is shown
export const DOMAIN = 'cadencestudy.com';

/** Forwarding needs an account with an email (not a guest, not the demo). */
export const forwardingPossible = () => !DEMO && app.S?.account?.mode === 'cloud' && !!app.cloud?.signedIn && !app.cloud.user()?.anonymous;

/**
 * The events to show, from every row in the account: a later email that says an
 * event moved takes the older one's place, one that cancels it takes it off,
 * and a repeat is shown once (lib/mailEvents.js merge, the rules the extension
 * uses for Gmail). `gone` is what that left out and was not hidden yet: hidden
 * in the account too, so it does not come back when the newer email's event is
 * cleared away.
 */
export function settle(rows) {
  const all = rows.map((r) => r?.event).filter((e) => e && typeof e.id === 'string' && e.mail);
  const kept = merge([], all).events;
  const hidden = new Set(rows.filter((r) => r.hidden).map((r) => r.event?.id));
  const shown = new Set(kept.map((e) => e.id));
  return { events: kept.filter((e) => !hidden.has(e.id)), gone: all.map((e) => e.id).filter((id) => !shown.has(id) && !hidden.has(id)) };
}

const blank = () => ({ enabled: false, events: [], assignments: [], address: '', confirmCode: null, confirmLink: null, confirmAt: null, confirmDone: null, lastMailAt: null, lastSync: null, lastTry: null, error: null });

/** This device's copy of forwarding: the address and what came to it. */
export const forwarded = () => app.S?.sources?.forwarded || blank();

const save = (fn) => persist((st) => { st.sources.forwarded = { ...blank(), ...(st.sources.forwarded || {}) }; fn(st.sources.forwarded); }, { edit: false });

/** The student's time zone, as their browser names it. */
const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };

/** Read the address and the events from the account. Returns false when forwarding is off. */
export async function loadForwarding() {
  if (!forwardingPossible()) return false;
  let rows;
  try {
    rows = await app.cloud.rest('mail_inboxes?select=token,confirm_code,confirm_at,last_mail_at');
  } catch (e) {
    await save((f) => { f.lastTry = new Date().toISOString(); f.error = e.offline ? null : 'Could not check your Cadence email address.'; });
    return false;
  }
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) {
    if (forwarded().enabled || forwarded().events.length) await persist((st) => { st.sources.forwarded = blank(); }, { edit: false });
    return false;
  }
  let events = forwarded().events;
  let error = null;
  try {
    // Hidden ones are read too: an event the student deleted must still replace the one it moved.
    const list = await app.cloud.rest('forwarded_events?select=event,hidden&order=arrived_at.desc&limit=300');
    const settled = settle(Array.isArray(list) ? list : []);
    events = settled.events;
    for (const id of settled.gone) app.cloud.rest('rpc/hide_forwarded_event', { method: 'POST', body: { p_id: id, p_hidden: true } }).catch(() => {});
  } catch (e) { error = e.offline ? null : 'Could not load the events from your forwarded email.'; }
  // Google never says a forwarding address was confirmed. The box is put away
  // when the student says so, or once any later email has arrived.
  const fresh = row.confirm_at && Date.now() - +new Date(row.confirm_at) < 2 * 86400000
    && !(row.last_mail_at && +new Date(row.last_mail_at) > +new Date(row.confirm_at))
    && forwarded().confirmDone !== row.confirm_at;
  await save((f) => {
    Object.assign(f, {
      enabled: true, events, error,
      address: `${row.token}@${DOMAIN}`,
      confirmCode: fresh && /^\d{4,12}$/.test(row.confirm_code || '') ? row.confirm_code : null,
      confirmLink: fresh && isConfirmLink(row.confirm_code) ? row.confirm_code : null,
      confirmAt: row.confirm_at, lastMailAt: row.last_mail_at,
      lastTry: new Date().toISOString(), lastSync: error ? f.lastSync : new Date().toISOString()
    });
  });
  return true;
}

/** Turn forwarding on: makes the address (the first time) and shows it. */
export async function turnOn() {
  if (!forwardingPossible()) throw new Error('Make an account with your email first. Forwarding is not available to guests.');
  await app.cloud.rest('rpc/start_mail_forwarding', { method: 'POST', body: { p_tz: timeZone() } });
  await loadForwarding();
}

/** "I confirmed it": put the confirmation box away on this device. A new confirmation shows again. */
export const confirmDone = () => save((f) => { Object.assign(f, { confirmDone: f.confirmAt, confirmCode: null, confirmLink: null }); });

/** Turn forwarding off: the address and every event found through it are deleted. */
export async function turnOff() {
  await app.cloud.rest('rpc/stop_mail_forwarding', { method: 'POST', body: {} });
  await persist((st) => { st.sources.forwarded = blank(); }, { edit: false });
}

/** Hide one event (Delete), or show it again (Undo). Returns the event, or null. */
export async function hideForwarded(id, hidden = true) {
  const event = forwarded().events.find((e) => e.id === id) || (hidden ? null : trash.get(id));
  if (!event) return null;
  if (hidden) {
    trash.set(id, event);
    await save((f) => { f.events = f.events.filter((e) => e.id !== id); });
  }
  let ok = false;
  try { ok = await app.cloud.rest('rpc/hide_forwarded_event', { method: 'POST', body: { p_id: id, p_hidden: hidden } }) === true; } catch { ok = false; }
  if (hidden && !ok) { await save((f) => { if (!f.events.some((e) => e.id === id)) f.events.push(event); }); return null; }
  if (!hidden && ok) { trash.delete(id); await save((f) => { if (!f.events.some((e) => e.id === id)) f.events.push(event); }); }
  return ok ? event : null;
}
const trash = new Map();

/** Is this one of the events found in forwarded email? */
export const isForwarded = (id) => /^mail_fw[0-9a-f]{24}_\d{1,2}$/.test(String(id || ''));

let timer = null;
/** Keep the events current while a page is open: now, when it is shown again, and every 10 minutes. */
export function startForwarding() {
  if (timer || !forwardingPossible()) return;
  const tick = () => { if (document.visibilityState === 'visible') loadForwarding().then(() => render()).catch(() => {}); };
  timer = setInterval(tick, EVERY);
  document.addEventListener('visibilitychange', tick);
  tick();
}
