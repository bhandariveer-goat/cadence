// Insights: how Cadence is used, for the person who runs it. The anonymous
// usage records (lib/metrics.js, panel/insight.js) are locked away from
// everyone, so this page asks the database for totals with insights() in
// supabase/schema.sql, which answers only an account listed in its owners
// table. Nobody else gets anything: they are told this page is not theirs.
//
// Opened at /app?insights=1 on the website, after signing in with an email.
// It is not linked from anywhere, is not in the extension, and keeps nothing:
// the totals are held in memory while this screen is open.

import { app, render, push } from '../core.js';
import { svg, I, esc } from '../ui.js';

// Where the screen is: idle, loading, ready, signin (not signed in with an
// email), denied (signed in, but not an owner) or failed.
const state = { status: 'idle', days: 30, data: null, error: '', at: null };
const RANGES = [7, 30, 90];

const num = (v) => Number(v) || 0;
const fmt = (v) => num(v).toLocaleString();
const share = (a, b) => (num(b) ? `${Math.round((100 * num(a)) / num(b))}%` : 'none yet');
const mins = (v) => (v == null ? 'none yet' : `${num(v)} min`);
const secs = (v) => {
  if (v == null) return 'none yet';
  const s = Math.round(num(v));
  return s >= 90 ? `${Math.round(s / 60)} min` : `${s} sec`;
};
const ms = (v) => (v == null ? 'none yet' : num(v) >= 1000 ? `${(num(v) / 1000).toFixed(1)} sec` : `${Math.round(num(v))} ms`);

// Names in the code, in words. A name not listed is shown as it is.
const WORDS = {
  'signin:shown': 'Saw the sign-up screen',
  'signin:started': 'Started typing',
  'signin:submitted': 'Sent the form',
  'signin:done': 'Got in',
  'auth:seen': 'Saw the start screen, new to Cadence',
  'auth:create': 'Opened Create Account',
  'auth:typed': 'Typed in Create Account',
  'auth:sent': 'Sent it (a code went out, or Google)',
  'auth:made': 'Made an account',
  'auth:guest': 'Continued as a guest',
  'auth:guest-made': 'A guest made an account',
  'auth:signin': 'Opened Sign In',
  'auth:signed-in': 'Signed in',
  'setup:arrived': 'Arrived with a week already set up',
  'setup:canvas:connected': 'Connected Canvas during setup',
  'setup:canvas:skip': 'Skipped the Canvas screen',
  'setup:start': 'Started setup',
  'setup:activities:next': 'Picked activities and went on',
  'setup:activities:skip': 'Skipped the activities screen',
  'setup:activities:typed': 'Typed what they do',
  'setup:back': 'Went back a screen',
  'setup:done': 'Finished setup',
  onboarded: 'Finished setup',
  has_work: 'Added a first assignment or activity',
  checked_in: 'Made a first check-in',
  connected: 'Connected a calendar'
};
const words = (name) => WORDS[name] || String(name);

/** Opens the page and asks for the totals. */
export function openInsights() {
  push('insights');
  if (state.status === 'idle' || state.status === 'signin' || state.status === 'failed') load();
}

// Asks the database for the totals (insights()), or shows the sign-in prompt when this is not a signed-in account.
async function load() {
  if (!app.cloud?.signedIn || app.S?.account?.mode !== 'cloud') {
    state.status = 'signin';
    return render();
  }
  state.status = 'loading';
  render();
  try {
    state.data = await app.cloud.rest('rpc/insights', { method: 'POST', body: { p_days: state.days } });
    state.status = state.data ? 'ready' : 'failed';
    state.error = state.data ? '' : 'The database sent nothing back.';
    state.at = new Date();
  } catch (e) {
    // The database refuses anyone who is not an owner with the same words for every kind of refusal.
    state.status = /not allowed/i.test(e.message) ? 'denied' : 'failed';
    state.error = e.offline ? e.message : 'Cadence could not read the totals. Try again in a minute.';
    state.data = null;
  }
  render();
}

// ------------------------------------------------------------------ drawing

/** Horizontal bars, one row each: a label, a bar as wide as its value, and a figure. */
function bars(rows, { label, value, note, max }) {
  if (!rows.length) return '<p class="m">Nothing recorded yet.</p>';
  const top = max || Math.max(1, ...rows.map((r) => num(value(r))));
  return `<div class="ix-bars" role="list">${rows.map((r) => {
    const w = Math.min(100, Math.round((100 * num(value(r))) / top));
    return `<div class="ix-row" role="listitem">
      <span class="ix-label">${esc(label(r))}</span>
      <span class="ix-track" aria-hidden="true"><i style="width:${num(value(r)) > 0 ? Math.max(2, w) : 0}%"></i></span>
      <span class="ix-num num">${esc(note(r))}</span></div>`;
  }).join('')}</div>`;
}

/** The people who opened Cadence each day, as columns. */
function daily(rows) {
  if (!rows.length) return '<p class="m">Nothing recorded yet.</p>';
  const W = 600, H = 120, base = 104;
  const top = Math.max(1, ...rows.map((r) => num(r.active)));
  const step = W / rows.length;
  const total = rows.reduce((a, r) => a + num(r.active), 0);
  const cols = rows.map((r, i) => {
    const h = Math.round((88 * num(r.active)) / top);
    const day = new Date(`${r.day}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
    return `<rect class="ix-col" x="${(i * step + step * 0.15).toFixed(1)}" y="${base - h}" width="${(step * 0.7).toFixed(1)}" height="${Math.max(h, num(r.active) ? 1 : 0)}"><title>${esc(day)}: ${fmt(r.active)} installs active${r.visits != null ? `, ${fmt(r.visits)} visits started` : ''}</title></rect>`;
  }).join('');
  const first = new Date(`${rows[0].day}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
  const last = new Date(`${rows[rows.length - 1].day}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `<svg class="ix-daily" viewBox="0 0 ${W} ${H}" role="img" aria-label="Installs active each day, ${esc(first)} to ${esc(last)}. Busiest day ${fmt(top)}, ${fmt(total)} in all.">
    <line class="ix-axis" x1="0" x2="${W}" y1="${base + 0.5}" y2="${base + 0.5}"/>
    ${cols}
    <text class="ix-tick" x="0" y="${H - 2}">${esc(first)}</text>
    <text class="ix-tick" x="${W}" y="${H - 2}" text-anchor="end">${esc(last)}</text>
    <text class="ix-tick" x="0" y="10">${fmt(top)}</text></svg>`;
}

const stat = (label, value) => `<div class="ix-stat"><div class="ix-big num">${esc(value)}</div><div class="m">${esc(label)}</div></div>`;
const section = (title, lead, body) => `<section class="ix-section">
  <div class="section-head"><h2>${esc(title)}</h2></div>
  ${lead ? `<p class="m ix-lead">${esc(lead)}</p>` : ''}
  <div class="card">${body}</div></section>`;

// The day a date falls on, short: "Dec 13".
const dayName = (k) => (k ? new Date(`${k}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '');
const AUTH_ORDER = ['auth:seen', 'auth:create', 'auth:typed', 'auth:sent', 'auth:made'];

// Turns the totals the database returned into the report the page draws.
// Every section says what it counts (people, installs, visits or presses),
// over which days, out of what, and what it cannot be compared with.
function report(d) {
  const acc = d.accounts || {};
  const ins = d.installs || d.overview || {};
  const visits = d.visits || {};
  const setup = d.setup || {};
  const tour = d.tour || {};
  const early = d.early_errors || {};
  const signup = d.signup || [];
  const seen = num(signup.find((s) => s.name === 'auth:seen')?.browsers);
  const before = d.signup_before || [];
  const days = `the last ${d.days} days (${dayName(d.first_day)} to ${dayName(d.today)}, Pacific time)`;

  return `
    <p class="m ix-lead">All numbers are for ${esc(days)}, unless they say otherwise. Days are calendar days in Pacific time${d.pacific_from ? `; counts before ${esc(dayName(d.pacific_from))} were dated by the UTC day, which starts at 4pm Pacific, so a day there can be off by one` : ''}.</p>

    ${section('Accounts', 'People, as the sign-in service counts them, whether or not they share usage data. Registered: an email confirmed, or the 13-or-older step done. Unfinished: an email typed whose code was never entered. Guests: a week saved with no email. Hidden: the assistant\'s count for someone using only a name. Not comparable with installs: one person can have several installs, and an install carries no account.',
      `<div class="ix-stats">${stat('Registered accounts', fmt(acc.registered))}${stat('Registered in these days', fmt(acc.registered_in_range))}${stat('Made from a guest, in these days', fmt(acc.from_guest_in_range))}${stat('Guests with a saved week', fmt(acc.guests))}${stat('Unfinished sign-ups', fmt(acc.unfinished))}${stat('Hidden assistant accounts', fmt(acc.hidden))}</div>`)}

    ${section('Installs', 'An install is one browser with usage data on; it is active on a day it was used. Left out: anyone who turned usage data off, and any install that signed out, since signing out deletes its records. One person on a phone and a laptop is two installs.',
      `<div class="ix-stats">${stat('Active today', fmt(ins.today ?? ins.active_today))}${stat('Active in 7 days', fmt(ins.days_7 ?? ins.active_7_days))}${stat('Active in 30 days', fmt(ins.days_30 ?? ins.active_30_days))}${stat('Ever', fmt(ins.ever ?? ins.installs))}</div>`)}

    ${section('Each day', `Installs active on each day. A visit counts on the day it started, so the two can differ: one install can make several visits in a day.`, daily(d.daily || []))}

    ${section('Visits', 'A visit starts when Cadence is opened, or is used again after half an hour away. Its length is the time it was in use. Visits before Dec 13 were counted only if they ended cleanly, so some are missing from earlier days.',
      `<div class="ix-stats">${stat('Visits', fmt(visits.visits))}${stat('Visits today', fmt(visits.today))}${stat('Installs that visited', fmt(visits.installs))}${stat(`Middle length, of ${fmt(visits.known_length)} known`, mins(visits.median_minutes))}</div>`)}

    ${section('Coming back', 'Installs. Of those whose day 1, 7 or 30 is over, how many were active exactly that many days after their first active day. Installs too new to tell are left out, and so are installs that signed out.',
      bars(d.retention || [], {
        label: (r) => `Back after ${r.after_days} ${num(r.after_days) === 1 ? 'day' : 'days'}`,
        value: (r) => (num(r.installs) ? (100 * num(r.came_back)) / num(r.installs) : 0), max: 100,
        note: (r) => (num(r.installs) ? `${share(r.came_back, r.installs)} (${fmt(r.came_back)} of ${fmt(r.installs)})${num(r.too_new) ? `, ${fmt(r.too_new)} too new` : ''}` : `too early${num(r.too_new) ? `, ${fmt(r.too_new)} too new` : ''}`)
      }))}

    ${section('The way in', 'Browsers, each counted once per step in 30 days, with no ID. A later step counts the ones before it, so a step never shows more browsers than the one above it. Browsers that have had an account are not counted as new. Percentages are of browsers that saw the start screen. Counted this way since Dec 13; the extension and the website are separate browsers.',
      bars(signup, { label: (r) => words(r.name), value: (r) => r.browsers, max: Math.max(1, seen, ...signup.map((r) => num(r.browsers))),
        note: (r) => `${fmt(r.browsers)}${seen && r.name !== 'auth:seen' && AUTH_ORDER.concat('auth:guest', 'auth:guest-made').includes(r.name) ? `, ${share(r.browsers, seen)}` : ''}` })
      + (before.length ? `<p class="m mt4">Before Dec 13, counted per page load, not per person, with sign-ins mixed in: ${before.map((r) => `${esc(words(r.name))} ${fmt(r.times)}`).join(', ')}.</p>` : ''))}

    ${section('Setup', `Installs. Finished here: went through the setup screens in this browser, in ${secs(setup.median_seconds)} for the middle one and ${secs(setup.p90_seconds)} or less for nine in ten. Arrived set up: signed in to a week set up somewhere else, so there was nothing to set up. Started: saw the first setup screen.`,
      `<div class="ix-stats">${stat('Started setup', fmt(setup.started))}${stat('Finished here', fmt(setup.finished_here))}${stat('Arrived set up', fmt(setup.arrived))}</div>`
      + bars(d.setup_steps || [], { label: (r) => words(r.name), value: (r) => r.installs, note: (r) => `${fmt(r.installs)} installs` }))}

    ${section('The tour', `Installs: shown to ${fmt(tour.shown)}, finished by ${fmt(tour.finished)}, skipped by ${fmt(tour.skipped)} (${share(tour.skipped, tour.shown)} of those who saw it). The bars are skips, by the stop they happened on.`,
      bars(d.tour_skips || [], { label: (r) => `Skipped on stop ${r.stop} of 6`, value: (r) => r.times, note: (r) => `${fmt(r.times)}` }))}

    ${section('Where the time goes', 'Screen stays: one continuous period on a screen while the page is showing; it ends when another screen opens or the page is hidden. Minutes are time in use (a minute without a press stops the clock), so they are a floor. A short stay does not mean the screen was disliked: it may have answered the question quickly. ":sheet" is a sheet open over that screen.',
      bars(d.screens || [], { label: (r) => r.screen, value: (r) => r.total_minutes,
        note: (r) => `${num(r.total_minutes)} min in ${fmt(r.stays)} stays, middle stay ${secs(r.median_stay_seconds)}, ${fmt(r.installs)} installs` }))}

    ${section('What gets pressed', 'Presses: every press of a control, by its name in the code. Installs: how many different installs pressed it.',
      bars(d.most_pressed || [], { label: (r) => r.control, value: (r) => r.presses, note: (r) => `${fmt(r.presses)} presses, ${fmt(r.installs)} installs` }))}

    ${section('What hardly gets pressed', 'The least pressed controls that were pressed at all. A control on neither list was not pressed in these days.',
      bars(d.least_pressed || [], { label: (r) => r.control, value: (r) => r.presses, note: (r) => `${fmt(r.presses)} presses, ${fmt(r.installs)} installs` }))}

    ${section('Pressed but not a button', 'Presses on something that is not a control: where the design looks pressable and is not.',
      bars(d.dead_clicks || [], { label: (r) => `${r.pressed_on} on ${r.screen}`, value: (r) => r.presses, note: (r) => `${fmt(r.presses)} presses, ${fmt(r.installs)} installs` }))}

    ${section('Pressed again and again', 'Three presses or more on the same control within one second, counted once each time. Often something looked frozen; for arrows and steppers it can just be someone going fast.',
      bars(d.rage_clicks || [], { label: (r) => `${r.control} on ${r.screen}`, value: (r) => r.bursts, note: (r) => `${fmt(r.bursts)} times, ${fmt(r.installs)} installs` }))}

    ${section('Errors', `${fmt(early.with_error)} of ${fmt(early.new_installs)} installs first seen in these days (${share(early.with_error, early.new_installs)}) hit an error in their first five minutes. The bars are errors, by kind and place in the code.`,
      bars(d.errors || [], { label: (r) => r.error, value: (r) => r.times, note: (r) => `${fmt(r.times)}, ${fmt(r.in_first_5_minutes)} in someone's first five minutes, ${fmt(r.installs)} installs` }))}

    ${section('Speed', 'How long Cadence takes to open, and how long its own requests take. Middle: half were faster. P90: nine in ten were faster; the slowest tenth waited longer.',
      bars(d.speed || [], { label: (r) => r.what, value: (r) => r.median_ms, note: (r) => `middle ${ms(r.median_ms)}, P90 ${ms(r.p90_ms ?? r.slowest_tenth_ms)}, ${fmt(r.times)} times` }))}

    ${section('Time to a first win', 'For installs that went through setup in this browser: minutes from agreeing to the terms to each first, for the middle install. Installs that arrived with a week already set up are left out.',
      bars(d.value || [], { label: (r) => words(r.milestone), value: (r) => r.median_minutes, note: (r) => `${mins(r.median_minutes)}, ${fmt(r.installs)} installs` }))}

    ${section('Where interest ran out', 'For installs not seen for a week (seen in the last 90 days): the screen they were last on and the last thing they did.',
      bars(d.stops || [], { label: (r) => `${r.last_thing} on ${r.last_screen}`, value: (r) => r.installs, note: (r) => `${fmt(r.installs)} installs` }))}

    <p class="hint ix-foot">These are estimates. Anyone can send these records, people who turned usage data off are not in them, and one person on two devices is two installs. Nothing here can say who anyone is.</p>`;
}

/** The Insights screen. */
export function viewInsights() {
  const head = `
    <button class="back" data-act="back">${svg(I.left, 16)} Go back</button>
    <section class="hello">
      <h1>Insights</h1>
      <p>How Cadence is being used, from the anonymous usage records. Totals only: nothing here names a student or shows what anyone typed.</p>
    </section>`;

  if (state.status === 'signin') {
    return `${head}<div class="card"><p class="card-title">Sign in with your email first</p><p class="card-sub">This page opens for the account of the person who runs Cadence. Sign in with your email, then open this address again.</p></div>`;
  }
  if (state.status === 'denied') {
    return `${head}<div class="card"><p class="card-title">This page is for the person who runs Cadence</p><p class="card-sub">Your account is not on its list.</p></div>`;
  }
  if (state.status === 'failed') {
    return `${head}<div class="card"><p class="card-title">The totals did not load</p><p class="card-sub">${esc(state.error)}</p><button class="btn soft small" data-act="insights-refresh">Try again</button></div>`;
  }
  if (state.status !== 'ready' || !state.data) {
    return `${head}<div class="card"><p class="m" role="status">Loading the totals.</p></div>`;
  }
  const when = state.at ? state.at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  return `${head}
    <div class="ix-bar">
      <div class="seg" role="group" aria-label="Time range">${RANGES.map((d) => `<button type="button" data-act="insights-days" data-days="${d}" aria-pressed="${state.days === d}">${d} days</button>`).join('')}</div>
      <span class="m">Updated ${esc(when)}</span>
      <button class="btn small ghost" data-act="insights-refresh">Refresh</button>
    </div>
    ${report(state.data)}`;
}

export const actions = {
  'insights-days': (el) => {
    const d = Number(el.dataset.days);
    if (!RANGES.includes(d) || d === state.days) return;
    state.days = d;
    load();
  },
  'insights-refresh': () => load()
};
