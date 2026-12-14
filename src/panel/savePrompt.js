// "Want to save your progress?": a small card for a guest, once their week
// holds something worth keeping (an assignment or an activity). It sits in a
// corner and covers nothing that matters, waits while a sheet, the tour or a
// sign-in screen is up, and comes back at most once, a week after Maybe Later.
// The plan remembers the answer (prompts), so it is not asked again elsewhere.

import { app, persist, DEMO } from './core.js';
import { hasSubstance } from '../lib/cloud.js';
import { openUpgrade } from './views/signin.js';
import { $ } from './ui.js';

const WEEK = 7 * 86400000;

/** Is it time to offer? A guest, set up, with something in the week, who has
    not said Maybe Later twice, or once in the last week. */
export function saveDue(S = app.S) {
  if (DEMO || S?.account?.mode !== 'guest' || !S.profile?.onboarded || !hasSubstance(S)) return false;
  const later = Number(S.prompts?.saveLater) || 0;
  if (later >= 2) return false;
  return !(later === 1 && Date.now() - (Number(S.prompts?.saveLaterAt) || 0) < WEEK);
}

/** Shows or hides the card, after every draw (app.js). Left as it is while it stays up. */
export function renderSavePrompt(gate) {
  const el = $('#save-prompt');
  if (!el) return;
  const show = !gate && saveDue() && !document.querySelector('dialog[open], .tour') && !['manage', 'delete'].includes(app.view);
  if (!show) { el.hidden = true; el.innerHTML = ''; return; }
  if (!el.hidden) return;
  el.innerHTML = `<h2 id="save-prompt-title">Want to save your progress?</h2>
    <p>Create an account to keep this week, and to open it on your phone and other computers. Right now only this browser can open it.</p>
    <div class="row gap2"><button class="btn primary small" data-act="save-create">Create an Account</button>
      <button class="btn ghost small" data-act="save-later">Maybe Later</button></div>`;
  el.hidden = false;
}

export const actions = {
  'save-create': () => { $('#save-prompt').hidden = true; openUpgrade('create'); },
  'save-later': () => {
    $('#save-prompt').hidden = true;
    return persist((st) => { st.prompts ||= {}; st.prompts.saveLater = (Number(st.prompts.saveLater) || 0) + 1; st.prompts.saveLaterAt = Date.now(); }, { recalc: false, edit: false });
  }
};
