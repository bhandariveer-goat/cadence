// Today: rings, the one thing to do now, the day as a path, and a glimpse of
// the crew. Nothing else. Every other detail is one tap deeper.

import {
  app, currentSession, runningSession, nextFutureSession, commitmentById, plannable, loadCrew, persist, go, push, insideCanvas, DEMO, connections
} from '../core.js';
import { cloudConfigured, CONFIG } from '../../config.js';
import { google } from '../../lib/sources/sources.js';
import { weekProgress, pendingCheckins, showUpStreak, sessionMinutes, weekStart, weeklyReview, activeDates } from '../../lib/habits.js';
import { dateKey, fmtTime, fmtMinutes, fmtDay, addDays, fmtClock } from '../../lib/util.js';
import { ringsDeck, timeline, ART, commitmentIcon, riskNames, connectionsBox } from './parts.js';
import { svg, I, esc, greeting, avatar, ago, colorFor, mmss, plural, KIND_ICON, dueLabel, isWide, isDesktop, activityColor } from '../ui.js';
import { dayWord } from '../../lib/agentops.js';
import { atRisk } from '../../lib/scheduler.js';
import { forwardingPossible } from '../forwarding.js';
import { composeGuide } from './guide.js';
import { stepsForSession, describeSteps } from '../../lib/guide.js';

/** The Today tab, top to bottom: the date, a greeting and a one-line summary;
    a nudge from a partner; a suggested next step; the block happening now or
    next (or a resting card); an activity waiting for its check-in; the rings;
    today's timeline; and, when work would not fit or days are running long, a
    card saying so. With nothing planned at all, it shows how to start. */
export function viewToday() {
  const S = app.S;
  const hasAnything = (S.commitments || []).some((c) => !c.archived) || Object.values(S.tasks).some((t) => plannable(t));
  if (!hasAnything) return emptyToday();

  const k = dateKey(new Date());
  const cur = currentSession();
  const pending = pendingCheckins(S).filter((c) => !S.skipped?.[`${c.id}|${k}`]);
  const nudge = (app.crew.nudges || []).find((n) => !n.seen);
  const risk = atRisk(S.plan);
  const stretched = (S.plan?.stretchDays || []).filter((d) => d >= k).sort();

  const date = new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  return `
    <section class="today-hero">
      <p class="hero-date">${esc(date)}</p>
      <h1>${greeting(S.profile.name)}</h1>
      <p class="hero-sum">${summaryLine()}</p>
    </section>

    ${connectCard()}
    ${nudge ? nudgeBanner(nudge) : ''}
    ${sundayCard() || nextStepCard()}
    ${cur ? nowCard(cur) : restCard()}
    ${pending.length ? pendingCard(pending[0]) : ''}
    ${tiredLine()}
    ${ringsDeck()}

    <div class="section">
      <div class="section-head"><h2>Today</h2><button class="link" data-act="go" data-tab="calendar">Open the week</button></div>
      ${timeline(k, { emptyText: 'Nothing on the calendar today.' })}
    </div>

    ${risk.length ? roomCard(risk) : stretched.length ? stretchCard(stretched) : ''}
    ${isWide() ? '' : `${connectCard() ? '' : connectionsBox()}${reviewCard()}${crewPeek()}`}
  `;
}

/** The line under the greeting: how many blocks today and about how long,
    when the day starts if Cadence moved it to fit how this student works,
    and the streak to keep. */
function summaryLine() {
  const S = app.S;
  const k = dateKey(new Date());
  const todays = (S.plan?.sessions || []).filter((s) => dateKey(new Date(s.start)) === k && !s.done);
  const mins = todays.reduce((a, s) => a + s.minutes, 0);
  const streak = showUpStreak(S);
  const dueToday = (S.commitments || []).filter((c) => !c.archived && weekProgress(c, S.checkins).left > 0).length;
  if (!todays.length && !dueToday) return 'Nothing is planned today.';
  const bits = [todays.length ? `${plural(todays.length, 'block')} planned today, about ${fmtMinutes(mins)}.` : 'Your plan for today is clear.'];
  // Say so when the day was shaped around how this student works.
  const moved = S.plan?.adapted?.start?.[k];
  const first = todays.slice().sort((a, b) => new Date(a.start) - new Date(b.start))[0];
  if (moved && first && fmtTime(first.start) === fmtClock(moved.at)) {
    bits.push(moved.why === 'told' ? `Starting at ${fmtClock(moved.at)}, as you asked.` : `Starting around ${fmtClock(moved.at)}, when you usually get going.`);
  }
  if (streak.days >= 2 && !streak.todayDone) bits.push(`Check in once to make it ${streak.days + 1} days in a row.`);
  return bits.join(' ');
}

/**
 * On Sundays, the week ahead: how much is due in the next seven days and how
 * much time is planned for it, with a way to look it over. Looking at it, or
 * "Not today", puts it away until next Sunday.
 */
function sundayCard() {
  const now = new Date();
  if (DEMO || now.getDay() !== 0) return '';
  const S = app.S;
  if (S.prompts?.sunday && dateKey(new Date(S.prompts.sunday)) === dateKey(now)) return '';
  const from = +addDays(weekStart(now), 7), to = +addDays(weekStart(now), 14);
  const within = (at) => { const t = +new Date(at); return t >= from && t < to; };
  const due = Object.values(S.tasks || {}).filter((t) => plannable(t) && t.due && within(t.due)).length;
  const mins = (S.plan?.sessions || []).filter((s) => !s.done && within(s.start)).reduce((a, s) => a + s.minutes, 0);
  if (!due && !mins) return '';
  const said = `${due ? `${plural(due, 'assignment')} due` : 'Nothing due yet'}${mins ? `, and ${fmtMinutes(mins)} planned` : ''}.`;
  return `<div class="card">
    <div class="card-title">Look over next week</div>
    <div class="card-sub">${said} Move anything that will not work before Monday starts.</div>
    <div class="row gap2 mt3"><button class="btn primary small" data-act="sunday-week">See next week</button>
      <button class="btn ghost small" data-act="prompt-dismiss" data-key="sunday">Not today</button></div>
  </div>`;
}

/**
 * Canvas, a calendar and email: what Cadence reads by itself, so it is the
 * first thing on Today until all three are connected. One row each, with its
 * own button; the first one still to connect gets the main button. "Not now"
 * puts the card away for a week (the Sync button in the header stays). A
 * student who said their school has no Canvas is not asked about it again.
 */
function connectCard() {
  const S = app.S;
  if (DEMO || S.settings?.role === 'teacher') return '';
  const p = S.prompts || {};
  if (p.connect && Date.now() - p.connect < 7 * 86400000) return '';
  const c = connections(S);
  const store = /^https:\/\/chromewebstore\.google\.com\//.test(CONFIG.site?.extensionUrl || '') ? CONFIG.site.extensionUrl : '';
  const canAdd = !google.available() && store && /Chrome\//.test(navigator.userAgent) && !/Mobile|Android/.test(navigator.userAgent);
  // With an account, email can also be forwarded to a Cadence address, which
  // works without the extension: the button then opens Calendars, where both are.
  const forward = !google.available() && forwardingPossible();
  const rows = [
    !p.canvas && { id: 'canvas', icon: I.canvas, name: 'Canvas', ...c.canvas, what: 'Every assignment and due date, as soon as it is posted', act: 'canvas-feed-sheet', label: 'Connect Canvas' },
    { id: 'calendar', icon: I.cal, name: 'Calendar', ...c.calendar, what: 'Practices, games and appointments, so nothing is planned on top of them', act: 'calendar-setup', label: 'Connect calendar' },
    { id: 'email', icon: I.mail, name: 'Email', ...c.email,
      what: google.available() ? 'Events in your Gmail, like a practice moved to Thursday, read on this computer'
        : forward ? 'Events in your email, like a practice moved to Thursday. Forward it to your own Cadence address'
          : 'Events in your Gmail, like a practice moved to Thursday. Read by the Cadence Chrome extension',
      act: google.available() ? 'gmail-connect' : 'open-calendars', label: 'Connect email', href: canAdd && !forward ? store : '' }
  ].filter(Boolean);
  if (rows.every((r) => r.on)) return '';
  const first = rows.find((r) => !r.on);
  return `<section class="card flush connect" aria-labelledby="connect-title">
    <div class="connect-head">
      <h2 class="card-title" id="connect-title">Connect Canvas, your calendar and email</h2>
      <p class="card-sub">Cadence plans around what it can see. Connect each one once and your week stays up to date on its own.</p>
    </div>
    ${rows.map((r) => `<div class="integration">
      <span class="ic ${r.on ? 'ok' : ''}">${svg(r.on ? I.check : r.icon, 18)}</span>
      <div class="grow"><div class="t">${r.name}</div>
        <div class="m">${r.on ? `Connected${r.error ? ', but it needs attention' : r.at ? ` · synced ${esc(ago(r.at))}` : ''}` : r.what}</div></div>
      ${r.on ? (r.error ? '<button class="btn small soft" data-act="open-calendars">Fix it</button>' : '')
        : r.href ? `<a class="btn small ${r === first ? 'primary' : 'soft'}" href="${esc(r.href)}" target="_blank" rel="noopener noreferrer">Add to Chrome</a>`
        : `<button class="btn small ${r === first ? 'primary' : 'soft'}" data-act="${r.act}">${r.label}</button>`}
    </div>`).join('')}
    <div class="connect-foot"><button class="btn ghost small" data-act="prompt-dismiss" data-key="connect">Not now</button></div>
  </section>`;
}

/**
 * One suggestion at a time, for whatever matters most next: not losing the
 * plan. It can be put away for a week. (Connecting Canvas is the card above.)
 */
function nextStepCard() {
  const S = app.S;
  if (DEMO) return '';
  const p = S.prompts || {};
  const tasks = Object.values(S.tasks || {});
  const age = Date.now() - +new Date(S.account?.createdAt || Date.now());
  const worth = S.sources?.canvasFeed?.enabled || tasks.filter((t) => plannable(t)).length >= 3 || age > 86400000;
  if (S.account?.mode === 'local' && cloudConfigured() && worth && !(p.email && Date.now() - p.email < 7 * 86400000)) {
    return stepCard('email', 'Keep your week safe', 'Right now your plan lives only in this browser, which can clear it. Add an email and it is saved to an account, and it is on your phone and other computers too.', 'Add an email', 'account-add-email', 'Not now');
  }
  return '';
}

// A suggested next step with its button and a "later" button that hides it
// (data-key says which step, so it stays hidden).
const stepCard = (key, title, sub, label, act, later) => `<div class="card">
  <div class="card-title">${title}</div>
  <div class="card-sub">${sub}</div>
  <div class="row gap2 mt3"><button class="btn primary small" data-act="${act}">${label}</button>
    <button class="btn ghost small" data-act="prompt-dismiss" data-key="${esc(key)}">${later}</button></div>
</div>`;

/** A nudge from a partner or club, until it is marked as read. */
function nudgeBanner(n) {
  return `<div class="nudge-banner">
    ${avatar(n.from, 40)}
    <div class="grow"><div class="card-title">${esc((n.from?.name || 'Someone').split(' ')[0])} nudged you</div>
      <div class="card-sub mt0">${esc(n.message)}</div></div>
    <button class="btn small soft" data-act="seen-nudge" data-id="${esc(n.id)}">Mark as read</button>
  </div>`;
}

/** An activity whose time has passed today, asking for its check-in. */
function pendingCard(c) {
  return `<div class="card k-activity" style="--c:${activityColor(c)}">
    <div class="row">
      <span class="kind-ic">${commitmentIcon(c)}</span>
      <div class="grow"><div class="card-title">How was ${esc(c.title)}?</div>
        <div class="card-sub">Check in so it counts toward this week.</div></div>
    </div>
    <div class="row mt3 gap2">
      <button class="btn primary" data-act="checkin" data-id="${esc(c.id)}">${svg(I.check, 16)} Check in</button>
      <button class="btn soft" data-act="skip-fixed" data-id="${esc(c.id)}">Skip today</button>
    </div>
  </div>`;
}

/** The block happening now, or next: what it is, which part of the work to
    focus on and up to two materials for it, a countdown while the timer runs,
    and its buttons (start, mark done, stop, move it later, open the guide). */
function nowCard(s) {
  const running = !!s.startedAt && !s.done;
  const c = s.commitmentId ? commitmentById(s.commitmentId) : null;
  const t = c ? null : app.S.tasks[s.taskId];
  const color = c?.color || colorFor(s);
  const startsIn = +new Date(s.start) - Date.now();
  const isToday = dateKey(new Date(s.start)) === dateKey(new Date());
  const kicker = running ? '<span class="live"></span>In progress' : !isToday ? 'Head start' : startsIn <= 0 ? 'Now' : `Next, at ${fmtTime(s.start)}`;
  const left = running ? Math.max(0, s.minutes * 60 - Math.floor((Date.now() - +new Date(s.startedAt)) / 1000)) : 0;

  let detail = '';
  if (c) {
    const p = weekProgress(c, app.S.checkins);
    detail = `<div class="now-meta">${s.minutes} min · session ${Math.min(p.done + 1, p.target)} of ${p.target} this week</div>
      ${c.why ? `<div class="now-why">${svg(I.heart, 16)}<span>${esc(c.why)}</span></div>` : ''}`;
  } else if (t) {
    const g = composeGuide(t);
    const focus = describeSteps(stepsForSession(g.steps, app.S.plan?.sessions || [], s));
    const mats = g.materials.filter((m) => m.type !== 'textbook').slice(0, 2);
    detail = `<div class="now-meta">${esc(s.courseName || 'Homework')} · ${s.minutes} min${s.parts > 1 ? ` · part ${s.part} of ${s.parts}` : ''}</div>
      ${focus ? `<div class="now-why">${svg(I.target, 16)}<span>${esc(focus)}</span></div>` : ''}
      ${mats.length ? `<div class="mat-chips">${mats.map((m) => `<button class="mat-chip" data-act="open-material" data-task="${esc(t.id)}" data-mid="${esc(m.id)}">
          <span class="mat-ic">${svg(I.file, 12)}</span><span>${esc(m.title)}</span></button>`).join('')}</div>` : ''}`;
  }

  return `<div class="now" style="--c:${c ? activityColor(c) : 'var(--k-work)'}">
    <div class="now-kicker">${kicker}</div>
    <div class="now-title">${esc(s.title)}</div>
    ${detail}
    ${running ? `<div class="clock" id="timer">${mmss(left)}</div>` : ''}
    <div class="now-actions">
      ${running
        ? `<button class="btn primary" data-act="${c ? 'checkin-session' : 'finish-session'}" data-id="${esc(s.id)}">${svg(I.check, 16)} Mark done</button>
           <button class="btn soft" data-act="stop-session" data-id="${esc(s.id)}">Stop timer</button>`
        : `<button class="btn primary" data-act="start-session" data-id="${esc(s.id)}">${svg(I.play, 14)} Start block</button>
           ${c ? `<button class="btn soft" data-act="checkin-session" data-id="${esc(s.id)}">Log it as done</button>` : ''}
           <button class="btn soft" data-act="skip-session" data-id="${esc(s.id)}">Move it later</button>`}
      <span class="grow"></span>
      ${t ? `<button class="btn ghost" data-act="open-guide" data-id="${esc(t.id)}">Open guide</button>` : ''}
    </div>
  </div>`;
}

/** Shown when nothing is due right now: done for today, or nothing waiting,
    with the next block offered as a head start if there is one. */
function restCard() {
  const nxt = nextFutureSession();
  const S = app.S;
  const done = (S.plan?.sessions || []).some((s) => s.done && dateKey(new Date(s.start)) === dateKey(new Date()))
    || (S.checkins || []).some((k) => k.date === dateKey(new Date()));
  return `<div class="card ${done ? 'good' : 'soft'}">
    <div class="card-title">${done ? "You're done for today" : 'Nothing left right now'}</div>
    <div class="card-sub">${done ? 'That counts.' : 'Nothing is waiting on you.'}${nxt ? ' If you want a head start:' : ''}</div>
    ${nxt ? `<div class="row mt3">
      <div class="grow small"><b>${esc(nxt.title)}</b><div class="text-2">${esc(fmtDay(nxt.start))} · ${nxt.minutes} min</div></div>
      <button class="btn small soft" data-act="start-session" data-id="${esc(nxt.id)}">Start it early</button>
    </div>` : ''}
  </div>`;
}

/**
 * Everything is in the plan; this says what that cost. Work planned after its
 * due date first, then (rarely) work with no free time at all.
 */
function roomCard(risk) {
  const assigned = risk.filter((u) => !u.commitmentId);
  const late = assigned.filter((u) => u.late);
  const names = riskNames(risk);
  const title = late.length === assigned.length && assigned.length ? 'Planned, but after it is due' : assigned.length ? 'No free time left for this' : 'No free time left for practice';
  const what = assigned.length ? 'Everything else is planned. Tell Cadence a night you can do more, or which one can wait.' : 'Homework took the time. Nothing with a due date is at risk.';
  return `<div class="card warm">
    <div class="card-title">${title}</div>
    <div class="card-sub">${names}${risk.length > 2 ? `, and ${risk.length - 2} more` : ''}. ${what}</div>
    <div class="row mt3 gap2">
      <button class="btn small soft" data-act="agent-open" data-seed="${assigned.length ? 'I can do more on ' : ''}">Ask Cadence to fit it in</button>
    </div>
  </div>`;
}

/** Days that go past their usual load so that everything fits. */
function stretchCard(days) {
  const names = days.slice(0, 3).map((d) => esc(dayWord(d)));
  return `<div class="card soft">
    <div class="card-title">Heavier than usual ${names.length > 1 ? `on ${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}</div>
    <div class="card-sub">Cadence went past the usual amount for ${days.length > 1 ? 'those days' : 'that day'} so that everything is planned before it is due. If that is too much, tell Cadence what can wait.</div>
    <div class="row mt3 gap2"><button class="btn small soft" data-act="agent-open" data-seed="This can wait: ">Tell Cadence what can wait</button></div>
  </div>`;
}

/**
 * The one thing no other planner asks: how much do you have in you tonight?
 * Shown only when there is a real evening of work ahead.
 */
function tiredLine() {
  const now = new Date();
  if (now.getHours() < 15) return '';
  const k = dateKey(now);
  const left = (app.S.plan?.sessions || []).filter((s) => !s.done && dateKey(new Date(s.start)) === k && +new Date(s.end) > +now).reduce((a, s) => a + s.minutes, 0);
  if (left < 60 || app.S.dayOverrides?.[k]) return '';
  return `<button class="ask-line" data-act="agent-open" data-seed="I am tired tonight, ">Not up for ${fmtMinutes(left)} tonight? Tell Cadence how much you can do.</button>`;
}

/** Sunday evening through Tuesday: last week's review is waiting. */
function reviewCard() {
  const S = app.S;
  const dow = new Date().getDay();
  const thisWeek = dateKey(weekStart());
  if (![0, 1, 2].includes(dow) || S.lastReviewWeek === thisWeek) return '';
  // Worth a look when there is something to look back on: activities, or
  // homework finished or worked on last week.
  const rv = weeklyReview(S);
  if (!(S.commitments || []).length && !rv.homework.finished && !rv.showUpDays) return '';
  if (dow === 0 && new Date().getHours() < 16) return '';
  return `<button class="card tap row" data-act="open-review">
    <span class="kind-ic">${svg(I.chart)}</span>
    <div class="grow"><div class="card-title">Your week in review</div><div class="card-sub">Two minutes: what worked, what to adjust.</div></div>
    ${svg(I.right, 18)}
  </button>`;
}

/** The two latest check-ins from the student's crew, on a phone, where the
    Crew tab is a tap away rather than on screen beside Today. */
function crewPeek() {
  if (!app.sync?.available) return '';
  if (!app.crew.loaded) { loadCrew(); return ''; }
  const items = app.crew.feed.filter((f) => !f.mine).slice(0, 2);
  if (!items.length) return '';
  return `<div class="section">
    <div class="section-head"><h2>Your crew</h2><button class="link" data-act="go" data-tab="crew">Open crew</button></div>
    ${items.map(feedCardCompact).join('')}
  </div>`;
}

/** A shorter version of a crew check-in, for Today. */
function feedCardCompact(f) {
  const mine = f.kudos.includes('me');
  return `<div class="feed-card k-activity">
    <div class="feed-head">
      ${avatar(f.who, 36)}
      <div class="grow"><div class="t">${esc(f.who.name.split(' ')[0])} · ${esc(f.title)}</div>
        <div class="m">${fmtMinutes(f.minutes)} · ${ago(f.at)}${f.note ? ` · ${esc(f.note)}` : ''}</div></div>
      <button class="kudos ${mine ? 'on' : ''}" data-act="kudos" data-id="${esc(f.id)}" aria-pressed="${mine}" aria-label="Give kudos">${svg(I.thumb, 18)}<span>${f.kudos.length || ''}</span></button>
    </div>
  </div>`;
}

/** Today with nothing planned yet: a note while Canvas is first read, or the
    quickest ways to a real plan (the Canvas feed link, or telling Cadence in
    plain words). */
function emptyToday() {
  // The first read of Canvas takes a few seconds. Saying so beats an empty week.
  if (insideCanvas && app.syncing) {
    return `<div class="empty" role="status">
      <div class="art">${ART}</div>
      <h2>Reading your Canvas courses</h2>
      <p>Your assignments are on their way. This takes a few seconds the first time.</p>
    </div>`;
  }
  // Off Canvas, the quickest way to a real plan is the Canvas feed link.
  const canvas = !insideCanvas && !app.S.sources?.canvasFeed?.enabled;
  return `<div class="empty">
    <div class="art">${ART}</div>
    <h2>Your week starts here</h2>
    <p>Connect what you already use, or tell Cadence what you have on in your own words, and it builds the week around it.</p>
    <div class="mt4 stack">
      <div class="q">Bring it in from</div>
      <div class="bring">
        ${canvas ? '<button class="btn primary" data-act="canvas-feed-sheet">Connect Canvas</button>' : ''}
        <button class="btn ${canvas ? 'soft' : 'primary'}" data-act="calendar-setup">Connect calendar</button>
        <button class="btn soft" data-act="open-calendars">Connect email</button>
      </div>
      <div class="q">Or add it yourself</div>
      <button class="btn soft" data-act="agent-open">Tell Cadence about your week</button>
      <button class="btn soft" data-act="add-commit">Add an activity</button>
      <button class="btn soft" data-act="go" data-tab="plan">Add an assignment</button>
    </div>
  </div>`;
}

export const actions = {
  'seen-nudge': async (el) => {
    const n = app.crew.nudges.find((x) => x.id === el.dataset.id);
    if (n) n.seen = true;
    app.sync?.seenNudge?.(el.dataset.id);
    const { render } = await import('../core.js');
    render();
  },
  // Opens next week on the calendar (its Monday, where the calendar shows one day at a time).
  'sunday-week': async () => {
    await persist((st) => { (st.prompts ||= {}).sunday = Date.now(); }, { recalc: false });
    app.calMode = isDesktop() ? 'week' : 'day';
    app.weekOffset = 1;
    app.planDay = dateKey(addDays(weekStart(new Date()), 7));
    go('calendar');
  },
  'prompt-dismiss': (el) => persist((st) => { (st.prompts ||= {})[el.dataset.key] = Date.now(); }, { recalc: false }),
  'skip-fixed': (el) => persist((st) => { (st.skipped ||= {})[`${el.dataset.id}|${dateKey(new Date())}`] = true; }, { recalc: false })
};

/** Right pane on wide screens: streak, what's coming, and the crew. */
export function side() {
  const S = app.S;
  const streak = showUpStreak(S);
  const k = dateKey(new Date());
  const upcoming = (S.plan?.days || []).filter((d) => d.date > k && d.sessions.some((s) => !s.done)).slice(0, 3);

  // This week, Monday to Sunday: which days counted toward the streak.
  const active = activeDates(S);
  const monday = weekStart();
  const week = [...Array(7)].map((_, i) => {
    const d = addDays(monday, i);
    const key = dateKey(d);
    return `
    ${connectCard() ? '' : connectionsBox()}<span class="wd${active.has(key) ? ' on' : ''}${key === k ? ' today' : ''}"><i></i><small>${esc(d.toLocaleDateString([], { weekday: 'narrow' }))}</small></span>`;
  }).join('');
  const shown = [...Array(7)].filter((_, i) => active.has(dateKey(addDays(monday, i)))).length;

  return `
    <div class="card streak-card">
      <div class="row">
        <span class="kind-ic streak-ic">${svg(I.flame)}</span>
        <div class="grow">
          <div class="card-title num">${streak.days}-day streak</div>
          <div class="card-sub mt0">${streak.todayDone ? 'Today is counted.' : 'Check in once today to keep it.'}${streak.best > streak.days ? ` Best: ${streak.best}.` : ''}${streak.freezes ? ` ${plural(streak.freezes, 'freeze')} ready.` : ''}</div>
        </div>
      </div>
      <div class="week-row" role="img" aria-label="Showed up ${shown} of 7 days this week">${week}</div>
    </div>

    ${reviewCard()}

    ${upcoming.length ? `<div class="section-head"><h2>Coming up</h2></div>
      <div class="card flush">${upcoming.map((d) => {
        const titles = [...new Set(d.sessions.filter((s) => !s.done).map((s) => s.title))];
        return `<div class="item tap" data-act="open-day" data-day="${d.date}" role="button" tabindex="0">
          <div class="grow"><div class="t">${esc(fmtDay(`${d.date}T12:00:00`))}</div>
            <div class="m">${esc(titles.slice(0, 2).join(', '))}${titles.length > 2 ? ` +${titles.length - 2}` : ''}</div></div>
          <span class="side">${fmtMinutes(d.minutes)}</span></div>`;
      }).join('')}</div>` : ''}

    ${crewPeek()}`;
}
