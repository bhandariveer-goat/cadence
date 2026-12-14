// Manage account: how you sign in, your data, and deleting the account. One
// screen further in than Account, on purpose: Sign Out is on Account, and
// Delete is here, so reaching for one can never press the other.
//
// Deleting takes three deliberate steps, on a screen of its own:
//   1. read what is deleted and what is not, and choose to go on;
//   2. type DELETE, and prove it is you (password, emailed code, or Google);
//   3. press "Permanently Delete My Account".
// Nothing here is a form that Enter can send: the last button has to be
// pressed. The database checks the word and how recently the person signed in
// again for itself (delete_my_account in supabase/schema.sql).

import { app, render, back, push, DEMO, deleteAccount, proveWithPassword, proveWithCode, sendProofCode, googleGo, googleReady } from '../core.js';
import { svg, I, esc, toast, $ } from '../ui.js';

const mode = () => app.S.account?.mode || 'none';
const email = () => app.S.account?.email || app.cloud?.user()?.email || '';
// How this account can sign in, as Supabase says: "email" (a password or an emailed code) and "google".
const methods = () => app.cloud?.user()?.providers || [];
const hasEmail = () => mode() === 'cloud' && (!methods().length || methods().includes('email'));
const hasGoogle = () => methods().includes('google');
// What the thing being deleted is called, for each kind of account.
const WHAT = { cloud: 'account', guest: 'guest data', local: 'data' };
const what = () => WHAT[mode()] || 'data';

const row = (act, icon, title, sub, right = svg(I.right, 16)) => `
  <div class="integration ${act ? 'tap' : ''}" ${act ? `data-act="${act}" role="button" tabindex="0"` : ''}>
    <span class="ic">${svg(icon, 18)}</span>
    <div class="grow"><div class="t">${title}</div><div class="m">${sub}</div></div>${act ? right : ''}</div>`;

/** Manage account: ways of signing in, a copy of your data, and, last and
    small, the way to delete it all. */
export function viewManage() {
  const cloud = mode() === 'cloud', guest = mode() === 'guest';
  const signedIn = !!app.cloud?.signedIn;
  return `
    <button class="back" data-act="back">${svg(I.left, 16)} Go back</button>
    <section class="hello"><h1>Manage account</h1></section>

    <div class="section-head"><h2>Signing in</h2></div>
    ${cloud ? `<div class="card flush">
      ${row('', I.mail, 'Email', esc(email()))}
      ${signedIn && hasEmail() ? row('account-password', I.lock, 'Password', 'Set or change the password you sign in with') : ''}
      ${signedIn && googleReady() ? (hasGoogle() ? row('', I.check, 'Google', 'Connected. You can sign in with Google or your email.')
        : row('account-google', I.you, 'Google', 'Connect it, to sign in without a password')) : ''}
    </div>` : `<div class="card soft">
      <div class="card-title">${guest ? 'You are using Cadence as a guest' : 'Your week is only in this browser'}</div>
      <div class="card-sub">${guest
        ? 'Your week is saved, but only this browser can open it. Create an account to open it anywhere.'
        : 'Create an account to save it and open it anywhere.'}</div>
      <button class="btn primary small mt3" data-act="account-create">Create an Account</button></div>`}

    <div class="section-head"><h2>Your data</h2></div>
    <div class="card flush">
      ${row('account-export', I.file, 'Download my data', 'Your plan and your chats with the assistant, as a file you can keep or read')}
    </div>

    <section class="delete-zone" aria-labelledby="delete-zone-title">
      <h2 id="delete-zone-title">Delete ${cloud ? 'account' : 'data'}</h2>
      <p>${cloud ? 'Permanently deletes your account and everything saved to it.' : 'Permanently deletes everything Cadence holds for you.'} To leave this browser and keep your week, use Sign Out on the Account page instead.</p>
      <button class="link quiet-danger" data-act="delete-open">Delete my ${what()}</button>
    </section>`;
}

// ---------------------------------------------------------------- deleting

/** Where the deletion is up to. Kept in memory only, and forgotten on leaving the screen. */
const draft = () => (app.deleting ||= { step: 'read', way: hasEmail() || !hasGoogle() ? 'password' : 'google', proved: false, word: '', error: '', errorFor: '' });
const set = (o) => { Object.assign(draft(), o); render(); };
const problem = (field) => { const d = draft(); return d.errorFor === field && d.error ? `<p class="field-error" id="delete-err-${field}" role="alert">${esc(d.error)}</p>` : ''; };
// Someone with an account has to show who they are; a guest has nothing to show.
const needsProof = () => mode() === 'cloud';

/** The deletion screen: first what it means, then the word, the proof and the last button. */
export function viewDelete() {
  const d = draft();
  const cloud = mode() === 'cloud', guest = mode() === 'guest';
  const top = `<button class="back" data-act="delete-cancel">${svg(I.left, 16)} Go back, keep everything</button>`;

  if (d.step === 'read') {
    return `<div class="leaving">${top}
      <h1>Delete your ${what()}?</h1>
      <p class="lead">This is permanent. There is no undo, and nobody can bring it back for you.</p>
      <h2>What is deleted</h2>
      <ul>
        <li>Your plan: every assignment, activity, check-in and setting, in this browser${cloud || guest ? " and in Cadence's database" : ''}.</li>
        ${cloud ? `<li>Your account: your name, ${esc(email() || 'your email')}, and your password or Google sign-in for Cadence.</li>
        <li>Everything you shared in Crew, and your partners and clubs. A club you lead passes to whoever joined it first. A class you teach is removed.</li>` : ''}
        <li>Your chats with the assistant.</li>
      </ul>
      <h2>What is not</h2>
      <ul>
        <li>Blocks Cadence added to your Google Calendar. To remove them, turn that off under Calendars first.</li>
        ${cloud ? '<li>The copy of your plan on another phone or computer, until you sign out of Cadence there.</li>' : ''}
      </ul>
      <p>Want a copy first? <button class="link" data-act="account-export">Download my data</button></p>
      <div class="leaving-actions">
        <button class="btn soft" data-act="delete-cancel">Keep my ${what()}</button>
        <button class="btn danger" data-act="delete-next">Continue to delete</button>
      </div></div>`;
  }

  const proof = !needsProof() ? '' : d.proved ? '<p class="form-success" role="status">You have shown it is you.</p>'
    : d.way === 'google' ? `<div class="field"><span>Show it is you</span>
        <button type="button" class="btn soft" data-act="delete-google">Continue with Google</button>${problem('proof')}
        ${hasEmail() ? '<button type="button" class="link mt3" data-act="delete-way" data-way="password">Use your password instead</button>' : ''}</div>`
      : d.way === 'code' ? `<label class="field"><span>The code we sent to ${esc(email())}</span>
        <input type="text" class="code-input" id="delete-code" inputmode="numeric" maxlength="10" autocomplete="one-time-code" spellcheck="false" placeholder="123456"></label>${problem('proof')}
        <p class="signin-more"><button type="button" class="link" data-act="delete-way" data-way="password">Use your password instead</button></p>`
        : `<div class="field"><label for="delete-password">Your password</label>
        <div class="with-btn"><input type="password" id="delete-password" autocomplete="current-password" spellcheck="false">
          <button type="button" class="btn soft" data-reveal="delete-password" data-what="the password" aria-label="Show the password">Show</button></div></div>${problem('proof')}
        <p class="signin-more"><button type="button" class="link" data-act="delete-send-code" ${d.sending ? 'aria-busy="true"' : ''}>${d.sending ? 'Sending a code…' : 'No password? Email me a code'}</button>
          ${hasGoogle() && googleReady() ? '<button type="button" class="link" data-act="delete-way" data-way="google">Use Google instead</button>' : ''}</p>`;
  return `<div class="leaving">${top}
    <h1>One last check</h1>
    <p class="lead">${cloud ? `This deletes the Cadence account for <b>${esc(email() || 'this email')}</b>` : `This deletes your ${what()}`}, now and for good.</p>
    <label class="field"><span>Type DELETE to confirm</span>
      <input type="text" id="delete-word" value="${esc(d.word)}" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12"></label>${problem('word')}
    ${proof}
    ${problem('all')}
    <div class="leaving-actions">
      <button class="btn soft" data-act="delete-cancel">Keep my ${what()}</button>
      <button type="button" class="btn danger-solid" data-act="delete-forever" ${d.busy ? 'aria-busy="true"' : ''}>${d.busy ? 'Deleting…' : `Permanently Delete My ${cloud ? 'Account' : 'Data'}`}</button>
    </div></div>`;
}

// What is typed is kept through a redraw, except the password and the code.
const typedWord = () => String($('#delete-word')?.value ?? draft().word).trim();
const point = (field) => document.getElementById({ word: 'delete-word', proof: draft().way === 'code' ? 'delete-code' : 'delete-password' }[field] || '')?.focus();
const refuse = (error, errorFor) => { set({ error, errorFor, busy: false, sending: false }); point(errorFor); };

/** The last button. Everything is checked again here, in order, before the
    one call that deletes; anything missing or wrong stops it and says so. */
async function deleteForever() {
  const d = draft();
  if (d.busy || d.step !== 'confirm') return;
  const word = typedWord();
  const secret = needsProof() && !d.proved ? String($(d.way === 'code' ? '#delete-code' : '#delete-password')?.value || '').trim() : '';
  d.word = word;
  if (word !== 'DELETE') return refuse(word.toUpperCase() === 'DELETE' ? 'Type it in capital letters: DELETE.' : 'Type the word DELETE here first.', 'word');
  if (needsProof() && !d.proved && !secret) {
    return refuse(d.way === 'google' ? 'Use Google above first, to show it is you.' : d.way === 'code' ? 'Type the code from the email.' : 'Type your password, to show it is you.', 'proof');
  }
  set({ busy: true, error: '', errorFor: '' });
  if (needsProof() && !d.proved) {
    try { await (d.way === 'code' ? proveWithCode(secret) : proveWithPassword(secret)); d.proved = true; }
    catch (e) { return refuse(`Nothing was deleted. ${e.message}`, 'proof'); }
  }
  try { await deleteAccount(word); }
  catch (e) {
    // Signed in too long ago by the time this arrived: ask who it is again.
    if (e.again) d.proved = false;
    return refuse(`Nothing was deleted. ${e.message}`, e.again ? 'proof' : 'all');
  }
  app.deleting = null;
}

export const actions = {
  'manage-open': () => { if (app.view !== 'manage') push('manage'); },
  'delete-open': () => { if (DEMO) return; app.deleting = null; push('delete'); },
  'delete-next': () => { set({ step: 'confirm', error: '' }); $('#view').scrollTop = 0; $('#delete-word')?.focus(); },
  'delete-cancel': () => { app.deleting = null; back(); },
  'delete-way': (el) => set({ way: el.dataset.way, word: typedWord(), error: '' }),
  'delete-send-code': async () => {
    if (draft().sending) return;
    set({ sending: true, word: typedWord(), error: '' });
    try { await sendProofCode(); set({ sending: false, way: 'code' }); $('#delete-code')?.focus(); }
    catch (e) { refuse(e.message, 'proof'); }
  },
  // Google answers on another page, which comes back here (core.js arriveFromGoogle). It only proves who it is: the word and the last button are still needed.
  'delete-google': async () => {
    draft().word = typedWord();
    try { if (await googleGo('prove')) set({ proved: true, error: '' }); }
    catch (e) { refuse(e.message, 'proof'); }
  },
  'delete-forever': () => deleteForever(),
  'account-google': async () => {
    try { if (await googleGo('link')) { render(); toast('Google is connected'); } }
    catch (e) { toast(e.message); }
  }
};
