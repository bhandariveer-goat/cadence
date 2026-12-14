// First run, after signing in: what you do outside class, Canvas, and when is
// school.
//
// Canvas has a screen of its own, second, because a plan with no homework in
// it shows a new student very little. It opens the "Connect your calendars"
// dialog (src/panel/setup.js) at its Canvas row, and can be skipped. It comes
// after the activities, when they have already seen what Cadence is for. Inside
// Canvas the assignments come in on their own, so that screen is left out and
// the other calendars are offered under the activities instead.
//
// It used to be five, and two of them asked when you like to work and how much
// a night. Nobody knows the answer to either, and the answers made every
// Tuesday identical whether or not Tuesday had a meet. Cadence works both out
// from the calendar now (lib/daymodel.js), so the questions are gone.

import { app, persist, render, insideCanvas, syncCanvas, loadCrew } from '../core.js';
import { svg, I, esc, KIND_ICON, daysLabel, range, activityColor, listJoin, plural } from '../ui.js';
import { open as openSetup } from '../setup.js';
import { scheduleLabel } from './parts.js';
import { presetCommitment } from './commitments.js';
import { interpret, applyOps } from '../../lib/agent.js';
import { step, setupSeconds } from '../insight.js';

const TILES = [
  { kind: 'practice', label: 'Music or art', sub: 'Instrument, voice, drawing', title: 'Instrument practice' },
  { kind: 'sport', label: 'A sport', sub: 'Practice, training, meets', title: 'Team practice' },
  { kind: 'club', label: 'A club or team', sub: 'Robotics, debate, MUN', title: 'Club meeting' },
  { kind: 'service', label: 'Volunteering', sub: 'Service hours', title: 'Volunteering' },
  { kind: 'work', label: 'A job', sub: 'Shifts and hours', title: 'Part-time job' },
  { kind: 'study', label: 'College apps', sub: 'Essays, applications', title: 'College essays' },
  { kind: 'project', label: 'A personal project', sub: 'Coding, writing, making', title: 'Personal project' },
  { kind: 'wellness', label: 'Health and fitness', sub: 'Workouts, running', title: 'Workout' }
];

/** The answers given so far in onboarding, kept until it is finished. Whether
    it has a Canvas screen is settled at the start, so connecting Canvas half
    way through does not move the screens about. */
function draft() {
  app.ob ||= { step: 0, picks: [], said: '', canvas: !insideCanvas && !canvasOn() };
  return app.ob;
}

// A Canvas link is connected and working.
const canvasOn = () => { const c = app.S.sources?.canvasFeed; return !!(c?.enabled && c.url && !c.error); };

/** The screens, in order. */
const steps = () => (draft().canvas ? ['activities', 'canvas', 'school'] : ['activities', 'school']);
// The screen being shown.
const stepName = () => steps()[Math.min(draft().step, steps().length - 1)];
/** Which setup screen is showing, by its code name (for the usage data, src/panel/insight.js). */
export const obStep = () => stepName();

// The buttons at the bottom of each screen: back (when there is a screen
// before) and next.
const foot = (next, back, style = 'primary') => `<div class="foot">
  ${back ? '<button class="btn ghost" data-act="ob-back">Go back</button>' : ''}
  <button class="btn ${style}" data-act="ob-next">${next}</button></div>`;

/** Onboarding, one screen at a time: the activities the student does
    (tiles to tap, or a sentence), then their school days and hours. */
export function viewOnboarding() {
  const o = draft();
  const S = app.S;
  const first = String(S.account?.name || S.profile.name || '').split(' ')[0];
  const list = (S.commitments || []).filter((c) => !c.archived);
  const name = stepName();

  if (name === 'activities') {
    const greet = o.step === 0 ? `${first ? `Hi ${esc(first)}.` : 'Welcome.'} ` : '';
    return `<div class="ob">
      <h1>${greet}What do you do outside class?</h1>
      <p class="lead">Homework has due dates and teachers. These don't, which is why they are the first thing to slip. Pick what is part of your week and Cadence will plan around it and keep count.</p>
      <div class="tiles">${TILES.map((t) => `<button class="tile k-activity" style="--c:${activityColor({ kind: t.kind })}" data-act="ob-pick" data-kind="${t.kind}" aria-pressed="${o.picks.includes(t.kind)}">
        <span class="kind-ic">${svg(KIND_ICON[t.kind])}</span><div><b>${t.label}</b><small>${t.sub}</small></div></button>`).join('')}</div>
      <label class="field mt4"><span>Or say it in your own words</span>
        <textarea data-ob-said rows="2" placeholder="Robotics Monday and Wednesday 3:45 to 5:30">${esc(o.said)}</textarea></label>
      ${o.canvas ? '' : calendarsRow()}
      ${foot(o.picks.length || o.said.trim() ? 'Add these to my week' : 'Skip for now', o.step > 0)}
    </div>`;
  }

  if (name === 'canvas') return canvasScreen();

  const sc = S.school;
  return `<div class="ob">
    <h1>${list.length ? 'Check the details' : 'One last thing'}</h1>
    <p class="lead">${list.length ? 'These are guesses. Tap one to set its days and times.' : 'When is school? Cadence keeps those hours clear and plans work after the last bell.'}</p>
    ${list.length ? `<div class="card flush">
      ${list.map((c) => `<div class="item tap k-activity" style="--c:${activityColor(c)}" data-act="edit-commit" data-id="${esc(c.id)}" role="button" tabindex="0">
        <span class="kind-ic">${svg(KIND_ICON[c.kind] || I.star)}</span>
        <div class="grow"><div class="t">${esc(c.title)}</div><div class="m">${esc(scheduleLabel(c, daysLabel))}</div></div>
        ${svg(I.edit, 18)}</div>`).join('')}
      <div class="item tap" data-act="add-commit" role="button" tabindex="0"><span class="kind-ic">${svg(I.plus)}</span>
        <div class="grow"><div class="t">Add another activity</div></div></div>
    </div>` : ''}
    <div class="card flush">
      <div class="item tap" data-act="school-sheet" role="button" tabindex="0">
        <span class="kind-ic k-school">${svg(I.school)}</span>
        <div class="grow"><div class="t">School</div><div class="m">${esc(daysLabel(sc.days))}, ${esc(range(sc.start, sc.end))}</div></div>
        ${svg(I.edit, 18)}</div>
    </div>
    <p class="hint">${insideCanvas
      ? 'Your assignments come in from Canvas on their own.'
      : S.sources?.canvasFeed?.enabled
        ? 'Your Canvas assignments are in, and new ones arrive on their own.'
        : 'You can connect Canvas any time with Connect at the top of the screen, or add assignments yourself.'}</p>
    ${foot('Show me my week', true)}
  </div>`;
}

/** The Canvas screen: why to connect it, the button that opens the dialog at
    its Canvas row, and once it is connected, how much came in. */
function canvasScreen() {
  const on = canvasOn();
  const due = (app.S.sources?.canvasFeed?.assignments || []).filter((a) => a.due && +new Date(a.due) > Date.now()).length;
  return `<div class="ob">
    <h1>${on ? 'Canvas is connected' : 'Bring in your homework from Canvas'}</h1>
    <p class="lead">${on
      ? `${due ? `${plural(due, 'assignment')} came in, and Cadence is planning the time to do ${due === 1 ? 'it' : 'them'}.` : 'Nothing is due in Canvas right now.'} New ones arrive on their own.`
      : 'Copy one link from Canvas and every due date comes in. Cadence then plans when to do each one, and new assignments arrive on their own.'}</p>
    ${on ? '' : `<div class="mb3"><button class="btn primary large" data-act="ob-canvas">${svg(I.canvas, 18)} Connect Canvas</button></div>
    <p class="hint">Cadence shows you where the link is. It can read your due dates, not change anything in Canvas.</p>`}
    ${calendarsRow()}
    ${foot(on ? 'Next' : 'Skip for now', true, on ? 'primary' : 'soft')}
  </div>`;
}

// The calendars the setup dialog connects, by the names a student knows them by.
const LINKS = { canvasFeed: 'Canvas', googleFeed: 'Google Calendar', outlookFeed: 'Outlook', icloudFeed: 'iCloud' };

/** The offer of the other calendars, under Canvas (or, inside Canvas, under
    the activities). Once one is connected it says which, and opens the same
    dialog to change them. */
function calendarsRow() {
  const on = Object.keys(LINKS).filter((id) => app.S.sources?.[id]?.enabled).map((id) => LINKS[id]);
  return `<div class="ob-alt">
    <p>${on.length ? `Connected: ${esc(listJoin(on))}.`
      : 'You can also connect Google Calendar, Outlook or iCloud, so Cadence knows when you are busy.'}</p>
    <button class="btn soft" data-act="ob-calendars">${on.length ? 'Change calendars' : 'Connect calendars'}</button>
  </div>`;
}

/** Ends onboarding and opens Today, starting the first Canvas sync and
    loading the crew where those are available. */
async function finish() {
  step('setup:done', setupSeconds());
  app.ob = null;
  app.stack = [];
  app.view = 'today';
  await persist((st) => { st.profile.onboarded = true; st.settings.role = st.settings.role || 'student'; });
  // Not quiet: the first sync says how many assignments came in.
  if (insideCanvas) syncCanvas();
  if (app.sync?.available) loadCrew();
}

/** Saves the current screen's answers and moves on. Picked activities are
    added from their presets, skipping kinds the student already has. */
async function next() {
  const o = draft();
  const name = stepName();
  if (name === 'activities') {
    const said = o.said.trim();
    // How the first screen was left: with activities picked or typed, or skipped.
    step(o.picks.length || said ? 'setup:activities:next' : 'setup:activities:skip', o.picks.length);
    if (said) step('setup:activities:typed');
    await persist((st) => {
      for (const kind of o.picks) {
        if (st.commitments.some((c) => c.kind === kind && !c.archived)) continue;
        const tile = TILES.find((t) => t.kind === kind);
        st.commitments.push(presetCommitment(kind, { title: tile?.title }));
      }
      if (said) applyOps(st, interpret(said, st, new Date()), new Date());
    });
    o.picks = [];
    o.said = '';
    o.step += 1;
    document.getElementById('view').scrollTop = 0;
    return render();
  }
  if (name === 'canvas') {
    // How the Canvas screen was left: connected, or skipped.
    step(canvasOn() ? 'setup:canvas:connected' : 'setup:canvas:skip');
    o.step += 1;
    document.getElementById('view').scrollTop = 0;
    return render();
  }
  return finish();
}

export const actions = {
  'ob-pick': (el) => {
    const o = draft();
    const k = el.dataset.kind;
    o.picks = o.picks.includes(k) ? o.picks.filter((x) => x !== k) : [...o.picks, k];
    el.setAttribute('aria-pressed', String(o.picks.includes(k)));
    const btn = document.querySelector('[data-act="ob-next"]');
    if (btn) btn.textContent = o.picks.length || o.said.trim() ? 'Add these to my week' : 'Skip for now';
  },
  'ob-next': () => next(),
  'ob-canvas': () => openSetup({ from: 'onboarding', focus: 'canvasFeed' }),
  'ob-calendars': () => openSetup({ from: 'onboarding' }),
  'ob-back': () => { step('setup:back'); const o = draft(); o.step = Math.max(0, o.step - 1); render(); }
};

export const submitActions = {};

/** The free-text box keeps its value across renders without a round trip. */
export function handleOnboardingInput(ev) {
  if (app.S.profile.onboarded || !app.ob || !ev.target.matches('[data-ob-said]')) return false;
  app.ob.said = ev.target.value;
  const btn = document.querySelector('[data-act="ob-next"]');
  if (btn) btn.textContent = app.ob.picks.length || app.ob.said.trim() ? 'Add these to my week' : 'Skip for now';
  return true;
}
