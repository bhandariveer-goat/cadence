// Starting, signing in and making an account: the screens shown before anyone
// is signed in, and the few asked just after (a password, a name, which plan).
//
// Three separate ways in, each with its own button and screen:
//   Create Account     email and password (or Google), and the box saying the
//                      person is 13 or older and agrees to the terms. Asked
//                      only here, when an account is made.
//   Sign In            email and password, or Google. Never the box.
//   Continue as Guest  no email: the week is saved to a guest account that only
//                      this browser can open, until the guest makes an account.
// On the website each has its own address (/app?start=create), so the homepage
// links straight to it and the browser's Back button goes between them.
// What each does is in core.js; why, in docs/design/ACCOUNTS.md.

import {
  app, render, signedIn, signInLocal, startGuest, sendRegistrationCode, confirmRegistration, signInPassword, sendSignInCode, signInWithCode,
  finishRegistration, cancelRegistration, chooseEntry, resolvePlanConflict, planConflict, nameAccount, hadAccount, noteConsent,
  googleGo, googleReady, resumeAside, setAsideWeeks, insideCanvas, STANDALONE, pendingInvite, params
} from '../core.js';
import { CONFIG, cloudConfigured } from '../../config.js';
import { countFunnel } from '../../lib/metrics.js';
import { addedWords } from '../../lib/merge.js';
import { svg, I, esc, toast, flash } from '../ui.js';
import { ART } from './parts.js';
import { startArt } from './startArt.js';

/**
 * A page of the website, by file name. On the website it is a sibling page.
 * In the Chrome extension it is the website's own copy when this copy knows
 * the site's address, so the store package does not need to carry the public
 * pages; an unpacked folder without one still has them alongside.
 */
export const pageUrl = (page) => (!/^https?:$/.test(location.protocol) && CONFIG.site?.domain
  ? new URL(`/${page}`, `https://${CONFIG.site.domain}`).href
  : new URL(`../../../${page}`, import.meta.url).href);

// Codes are six digits unless whoever runs the project chose longer ones.
const CODE = /^\d{6,10}$/;
// Passwords are at least this long. The project's own rule can ask for more,
// and the server then says what is missing.
const MIN_PASSWORD = 8;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// The screens that have an address of their own on the website.
const ROUTED = ['start', 'create', 'signin', 'forgot'];

// A new account's password, kept here between sending the code and checking
// it, so it can be set the moment the email is proven. Nowhere else: not in
// the plan, not in browser storage, and gone once it is used or abandoned.
let pendingPassword = '';

/** Where sign-in is up to, and what was typed, kept until it is done. */
function draft() {
  app.signin ||= {};
  if (!app.signin.step) {
    const asked = params.get('start');
    app.signin.step = ROUTED.includes(asked) ? asked : 'start';
  }
  return app.signin;
}

// The weeks guests left here when they signed out, read once per visit to the start screen.
let asideWeeks = null;
const loadAsides = () => { setAsideWeeks().then((list) => { asideWeeks = list.filter((x) => x.why === 'signout'); render(); }).catch(() => { asideWeeks = []; }); };

/** Goes to another screen. On the website it gets an address and a place in
    the browser's history, so Back returns to the screen before. */
function go(step, extra = {}) {
  const d = draft();
  Object.assign(d, { step, error: null, errorFor: null, busy: false, sending: false }, extra);
  if (STANDALONE && !insideCanvas && ROUTED.includes(step) && !d.upgrading) {
    const url = new URL(location.href);
    if (step === 'start') url.searchParams.delete('start'); else url.searchParams.set('start', step);
    if (url.href !== location.href) history.pushState({ cadenceSignin: step }, '', url.pathname + url.search);
  }
  render();
  document.querySelector('.signin input:not([type=hidden]):not([type=checkbox])')?.focus({ preventScroll: true });
}
// Back and Forward between the screens, on the website.
if (STANDALONE) {
  window.addEventListener('popstate', () => {
    if (signedIn() && !app.signin?.upgrading) return;
    const asked = new URLSearchParams(location.search).get('start');
    Object.assign(draft(), { step: ROUTED.includes(asked) ? asked : 'start', error: null, errorFor: null, busy: false });
    render();
  });
}

// The fields more than one form uses. A password field has Show beside it, and
// its value is never written back into the page: after an error it is typed again.
const emailField = (d) => `<label class="field"><span>Email</span>
  <input type="email" id="signin-email" name="email" value="${esc(d.email || '')}" autocomplete="email" spellcheck="false" placeholder="you@school.org" required data-error="Enter an email like you@school.org."></label>`;
const passwordField = (id, label, autocomplete, error) => `<div class="field"><label for="${id}">${label}</label>
  <div class="with-btn"><input type="password" id="${id}" name="password" autocomplete="${autocomplete}" spellcheck="false" required data-error="${esc(error)}">
    <button type="button" class="btn soft" data-reveal="${id}" data-what="the password" aria-label="Show the password">Show</button></div></div>`;
const formError = (d, ...fields) => (d.error && fields.includes(d.errorFor) ? `<p class="form-error" role="alert">${esc(d.error)}</p>` : '');
const back = (to = 'start') => `<button class="back" data-act="${draft().upgrading && to === 'start' ? 'signin-cancel' : 'signin-go'}" data-step="${to}">${svg(I.left, 16)} Go back</button>`;
const google = (d, purpose, label = 'Continue with Google') => (googleReady() ? `
  <button type="button" class="btn soft block google-btn" data-act="signin-google" data-purpose="${purpose}" ${d.busy === 'google' ? 'aria-busy="true"' : ''}>${label}</button>
  ${formError(d, 'google')}
  <div class="signin-or"><span>or with an email</span></div>` : '');

// Agreeing to the terms, and saying you are 13 or older: asked when an account
// is made (here, or for a first Google sign-in), never when signing in.
const consentBox = (d) => `
  <label class="toggle consent"><input type="checkbox" id="consent" name="consent" ${d.consented ? 'checked' : ''}><i></i>
    <span>I am 13 or older and agree to the <a href="${esc(pageUrl('terms.html'))}" target="_blank" rel="noopener">Terms</a> and the <a href="${esc(pageUrl('privacy.html'))}" target="_blank" rel="noopener">Privacy Policy</a>
      <small>If you are under 18, check with a parent or guardian first.</small></span></label>
  ${formError(d, 'consent')}`;
// What Continue as Guest means, said beside it, since pressing it is agreeing.
const GUEST_TERMS = () => `No email needed. Your week is saved, and only this browser can open it until you create an account. Continuing means you agree to the <a href="${esc(pageUrl('terms.html'))}" target="_blank" rel="noopener">Terms</a> and the <a href="${esc(pageUrl('privacy.html'))}" target="_blank" rel="noopener">Privacy Policy</a>, and that you are 13 or older.`;
const foot = () => `<p class="signin-foot">
  ${STANDALONE ? `<a href="${esc(pageUrl('demo.html'))}">Try a sample week</a>` : ''}
  <a href="${esc(pageUrl('privacy.html'))}" target="_blank" rel="noopener">Privacy</a>
  <a href="${esc(pageUrl('terms.html'))}" target="_blank" rel="noopener">Terms</a>
  <a href="${esc(pageUrl('contact.html'))}" target="_blank" rel="noopener">Contact</a></p>`;
const fmtDay = (iso) => new Date(iso).toLocaleDateString([], { month: 'long', day: 'numeric' });

/** The screen for where sign-in is up to. */
export function viewSignIn() {
  const d = draft();
  const cloud = cloudConfigured();
  const upgrading = !!d.upgrading;
  const guest = app.S.account?.mode === 'guest';

  if (d.step === 'deleted') {
    const was = { cloud: 'Your account was deleted', guest: 'Your guest data was deleted' }[d.was] || 'Your data was deleted';
    return `<div class="signin" role="status">
      <h1>${was}</h1>
      <p class="lead">${d.was === 'cloud' ? "Your account, its saved plan, and everything shared in Crew are gone from Cadence's database, and this browser has forgotten them too." : 'Everything Cadence held for you is gone, from this browser and from its database.'}</p>
      <button class="btn primary block" data-act="signin-go" data-step="start">Back to the start</button>
    </div>`;
  }

  // Just signed in: a password for next time. Asked before the "which plan?" question.
  if (d.step === 'password') {
    const reset = d.purpose === 'reset';
    return `<div class="signin">
      <h1>${reset ? 'Choose a new password' : 'Set your password'}</h1>
      <p class="lead">${d.purpose === 'create' ? 'Your account is made and you are signed in, but the password was not saved. Try it again here.'
        : reset ? 'You are signed in. From now on, sign in with your email and this password.' : 'Next time, sign in with your email and this password instead of waiting for a code.'}</p>
      <form class="signin-form" data-form="signin-setpass" autocomplete="on">
        <input type="email" name="email" value="${esc(d.email || '')}" autocomplete="username" hidden>
        ${passwordField('signin-pw', `New password <small>(at least ${MIN_PASSWORD} characters)</small>`, 'new-password', 'Choose a password.')}
        ${formError(d, 'password')}
        <button class="btn primary block" type="submit" ${d.busy ? 'aria-busy="true"' : ''}>${d.busy ? 'Saving…' : 'Save password'}</button>
      </form>
      <button class="link mt4" data-act="signin-skip-password">Skip for now</button>
      <p class="hint">You can set or change it any time under Account, Manage account.</p>
    </div>`;
  }

  if (d.step === 'conflict' || (planConflict() && !app.entry)) return conflictScreen(d);

  if (d.step === 'finish') {
    return `<div class="signin">
      <h1>One more step</h1>
      <p class="lead">This Google account is new to Cadence. Confirm this to create your account.</p>
      <form class="signin-form" data-form="signin-finish">
        ${consentBox(d)}
        <button class="btn primary block mt4" type="submit" ${d.busy ? 'aria-busy="true"' : ''}>${d.busy ? 'Creating your account…' : 'Create Account'}</button>
      </form>
      <button class="link mt4" data-act="signin-finish-cancel">Cancel and go back</button>
    </div>`;
  }

  // Signed in by opening the link in the email, so nobody has typed a name yet.
  if (d.step === 'name') {
    return `<div class="signin">
      <h1>You are signed in</h1>
      <p class="lead">One thing is missing: what should Cadence call you?</p>
      <form class="signin-form" data-form="signin-name" autocomplete="on">
        <label class="field"><span>Your name</span>
          <input type="text" name="name" value="${esc(d.name || '')}" maxlength="60" autocomplete="given-name" required data-error="Enter a name for Cadence to call you."></label>
        ${formError(d, 'name')}
        <button class="btn primary block" type="submit">Start planning</button>
      </form>
    </div>`;
  }

  if (d.step === 'code') {
    const making = d.purpose === 'create' || d.purpose === 'guest';
    return `<div class="signin">
      ${back(d.purpose === 'reset' ? 'forgot' : making ? 'create' : 'signin')}
      <h1>Check your email</h1>
      <p class="lead">${d.purpose === 'reset' ? `If <b>${esc(d.email)}</b> has a Cadence account, a code is on its way to it.` : `We sent a code to <b>${esc(d.email)}</b>.`} It can take a minute to arrive.</p>
      <form class="signin-form" data-form="signin-code" autocomplete="off">
        <label class="field"><span>Code</span>
          <input type="text" class="code-input" name="code" value="${esc(d.code || '')}" inputmode="numeric" maxlength="10" autocomplete="one-time-code" spellcheck="false" placeholder="123456" required data-error="Enter the code from the email."></label>
        ${formError(d, 'code')}
        <button class="btn primary block" type="submit" ${d.busy ? 'aria-busy="true"' : ''}>${d.busy ? 'Checking…' : making ? 'Create Account' : 'Continue'}</button>
      </form>
      <p class="form-success" id="signin-status" role="status"></p>
      <p class="signin-more">
        <button class="link" data-act="signin-resend" ${d.resending ? 'aria-busy="true"' : ''}>${d.resending ? 'Sending a new code…' : 'Send a new code'}</button>
        <button class="link" data-act="signin-go" data-step="${d.purpose === 'reset' ? 'forgot' : making ? 'create' : 'signin'}">Use a different email</button>
      </p>
      ${d.purpose === 'reset' ? '<p class="hint">No email after a few minutes? Check the address, and your spam folder. There may be no account with that address yet: <button class="link" data-act="signin-go" data-step="create">Create Account</button></p>' : ''}
    </div>`;
  }

  if (d.step === 'create') {
    if (!cloud) { d.step = 'start'; return viewSignIn(); }
    return `<div class="signin">
      ${back()}
      <h1>Create your account</h1>
      <p class="lead">${upgrading ? 'Your week comes with you, and you can open it anywhere: on the website and in the Chrome extension.' : 'Your week, saved to your account, on the website and in the Chrome extension.'}</p>
      ${google(d, 'create')}
      <form class="signin-form" data-form="signin-create" autocomplete="on">
        ${emailField(d)}
        ${passwordField('signin-pw', `Password <small>(at least ${MIN_PASSWORD} characters)</small>`, 'new-password', 'Choose a password.')}
        ${formError(d, 'email', 'password')}
        ${consentBox(d)}
        <button class="btn primary block mt4" type="submit" ${d.busy ? 'aria-busy="true"' : ''}>${d.busy ? 'Sending a code…' : 'Create Account'}</button>
      </form>
      <p class="hint">Cadence emails you a code to check the address is yours.</p>
      <p class="signin-more"><span>Already have an account? <button class="link" data-act="signin-go" data-step="signin">Sign In</button></span></p>
      ${upgrading || guest ? '' : `<p class="hint">Not ready for an account? <button class="link" data-act="signin-guest">Continue as Guest</button>. ${GUEST_TERMS()}</p>`}
    </div>`;
  }

  if (d.step === 'signin') {
    if (!cloud) { d.step = 'start'; return viewSignIn(); }
    return `<div class="signin">
      ${back()}
      <h1>Sign in</h1>
      ${upgrading && guest ? '<p class="lead">Your guest week can come with you: if the account has a week too, Cadence asks which to keep, or keeps both.</p>' : ''}
      ${google(d, 'signin')}
      <form class="signin-form" data-form="signin-password" autocomplete="on">
        ${emailField(d)}
        ${passwordField('signin-pw', 'Password', 'current-password', 'Enter your password.')}
        ${formError(d, 'email', 'password')}
        <button class="btn primary block" type="submit" ${d.busy ? 'aria-busy="true"' : ''}>${d.busy ? 'Signing in…' : 'Sign In'}</button>
      </form>
      <p class="signin-more"><button class="link" data-act="signin-go" data-step="forgot">Forgot your password?</button></p>
      <p class="signin-more"><span>New to Cadence? <button class="link" data-act="signin-go" data-step="create">Create Account</button></span>
        ${upgrading || guest ? '' : '<button class="link" data-act="signin-go" data-step="start">Continue as Guest</button>'}</p>
    </div>`;
  }

  if (d.step === 'forgot') {
    return `<div class="signin">
      ${back('signin')}
      <h1>Reset your password</h1>
      <p class="lead">Type your email. If it has a Cadence account, Cadence sends a code to it, and then you choose a new password. This works if you never set one, too.</p>
      <form class="signin-form" data-form="signin-forgot" autocomplete="on">
        ${emailField(d)}
        ${formError(d, 'email')}
        <button class="btn primary block" type="submit" ${d.busy ? 'aria-busy="true"' : ''}>${d.busy ? 'Sending a code…' : 'Send a code'}</button>
      </form>
    </div>`;
  }

  // The start: three ways in.
  countFunnel(hadAccount() ? null : 'auth:seen');
  if (asideWeeks === null) loadAsides();
  const invite = cloud ? pendingInvite() : null;
  const kept = (asideWeeks || []).slice(0, 3);
  return `<div class="signin start">
    <div class="art">${ART}</div>
    <h1>${insideCanvas ? 'Set up Cadence' : 'Start planning your week'}</h1>
    <p class="lead">Your classes, activities and assignments on one calendar, with the time to do them already planned.</p>
    ${params.get('welcome') === '1' && typeof chrome !== 'undefined' && chrome.runtime?.id ? '<div class="card soft small mb4" role="status"><b>Cadence is installed.</b> Open Canvas in this browser (refresh it if it was already open) and press the Cadence button at the bottom right. Your assignments come in from there. You can also start here first.</div>' : ''}
    ${invite ? `<div class="card soft small mb4" role="status"><b>You have an invite</b> to ${invite.kind === 'club' ? 'join a club' : 'be accountability partners'}. Partners and clubs need an account: Create Account or Sign In to accept it.</div>` : ''}
    ${kept.map((w) => `<div class="card soft mb4">
      <div class="card-title">${w.mode === 'guest' ? 'Your guest week is still here' : `${esc(w.name || 'Your')}'s week is still here`}</div>
      <div class="card-sub">Set aside ${esc(fmtDay(w.at))}${addedWords(w.holds) ? `, with ${esc(addedWords(w.holds))}` : ''}.</div>
      <button class="btn primary small mt3" data-act="signin-resume" data-id="${esc(w.id)}">Go back to it</button></div>`).join('')}
    ${d.error && d.errorFor !== 'local' ? `<p class="form-error" role="alert">${esc(d.error)}</p>` : ''}
    ${cloud ? `<div class="signin-choices">
      <button class="btn primary block" data-act="signin-go" data-step="create">Create Account</button>
      <button class="btn soft block" data-act="signin-go" data-step="signin">Sign In</button>
      <button class="btn ghost block" data-act="signin-guest" ${d.busy === 'guest' ? 'aria-busy="true"' : ''}>Continue as Guest</button>
    </div>
    <p class="hint">${GUEST_TERMS()}</p>` : `
    <form class="signin-form" data-form="signin-local" autocomplete="on">
      <label class="field"><span>Your name</span>
        <input type="text" name="name" value="${esc(d.name || d.canvasName || '')}" maxlength="60" autocomplete="given-name" required data-error="Enter a name for Cadence to call you."></label>
      ${consentBox(d)}
      ${formError(d, 'local')}
      <button class="btn primary block mt4" type="submit">${d.canvasName ? `Start as ${esc(d.canvasName.split(' ')[0])}` : 'Start planning'}</button>
    </form>
    <p class="hint">Your plan is kept in this browser.</p>`}
    ${foot()}
    ${insideCanvas ? '' : startArt()}
  </div>`;
}

/** Two plans: the account's and this browser's. Nothing is replaced without the person's answer. */
function conflictScreen(d) {
  if (app.entry) {
    return `<div class="signin">
      <h1>This account already has a week</h1>
      <p class="lead">This browser has a week too. What should Cadence keep?</p>
      ${formError(d, 'choice')}
      <div class="signin-choices">
        <button class="btn primary block" data-act="signin-keep" data-keep="both" ${d.busy ? 'aria-busy="true"' : ''}>Keep both</button>
        <p class="hint">Adds what is only in this browser to your account. The same assignment or activity is not added twice.</p>
        <button class="btn soft block" data-act="signin-keep" data-keep="account">Use the one saved to my account</button>
        <button class="btn soft block" data-act="signin-keep" data-keep="device">Use the one in this browser</button>
        <p class="hint">The one you do not choose is kept in this browser for 30 days, under Account, Manage account.</p>
      </div>
      <button class="link mt4" data-act="signin-entry-cancel">Cancel, and stay as I was</button>
    </div>`;
  }
  // Two plans for the account this device was already using.
  const diverged = app.S.cloud?.conflict === 'diverged';
  return `<div class="signin">
    <h1>${diverged ? 'Your plan changed in two places' : 'This account already has a plan'}</h1>
    <p class="lead">${diverged
      ? 'Changes were made on this device and somewhere else before they could be saved together. Cadence will not pick for you. Which plan should it keep?'
      : `There is a week saved under ${esc(app.S.account?.email || 'your account')}, and there is also one on this device. Which should Cadence use here?`}</p>
    ${formError(d, 'choice')}
    <div class="signin-choices">
      <button class="btn primary block" data-act="signin-keep" data-keep="cloud">Use the one saved to my account</button>
      <button class="btn soft block" data-act="signin-keep" data-keep="device">Keep what is on this device</button>
    </div>
    <p class="hint">The plan you do not choose is kept in this browser for 30 days, under Account, Manage account.</p>
  </div>`;
}

// Shows `message` next to the field it is about (`errorFor`) and stops the busy state.
const fail = (message, errorFor) => { Object.assign(draft(), { error: message, errorFor, busy: false, sending: false }); render(); };

/** True when the box is ticked; otherwise says so next to it. */
function consented(data) {
  if (data?.get?.('consent') === 'on' || document.getElementById('consent')?.checked) { draft().consented = true; noteConsent(); return true; }
  fail('Tick the box to say you are 13 or older and agree to the Terms and the Privacy Policy.', 'consent');
  document.getElementById('consent')?.focus();
  return false;
}

/** Where a successful sign-in goes next: the "which plan?" question, the
    13-or-older step, a password, a name if the account has none, or the app. */
function signedInNext(r = {}, said = 'Signed in') {
  const d = draft();
  if (r.conflict) return go('conflict');
  if (r.finish) return go('finish');
  if (r.passwordError) return go('password', { purpose: 'create', error: r.passwordError, errorFor: 'password' });
  if (!app.S.account?.name) return go('name', { name: '' });
  app.signin = null;
  render();
  toast(said);
  void d;
}

/** A new password, checked here before it goes anywhere. */
function newPassword(data) {
  const password = String(data.get('password') || '');
  if (password.length < MIN_PASSWORD) { fail(`Use at least ${MIN_PASSWORD} characters for the password.`, 'password'); return null; }
  return password;
}
const emailFrom = (data) => String(data.get('email') || '').trim().toLowerCase();

export const submitActions = {
  'signin-local': async (form, data) => {
    if (!consented(data)) return;
    try { await signInLocal(data.get('name')); app.signin = null; render(); }
    catch (e) { fail(e.message, 'local'); }
  },

  'signin-create': async (form, data) => {
    const d = draft();
    if (d.busy) return;
    const email = emailFrom(data);
    d.email = email;                      // kept through a mistake: only the password is typed again
    if (!EMAIL.test(email)) return fail('Enter an email like you@school.org.', 'email');
    const password = newPassword(data);
    if (!password) return;
    if (!consented(data)) return;
    Object.assign(d, { busy: true, error: null });
    render();
    countFunnel('auth:sent');
    try {
      pendingPassword = password;
      const kind = await sendRegistrationCode(email);
      go('code', { purpose: kind === 'guest' ? 'guest' : 'create', email, code: '' });
    } catch (e) { pendingPassword = ''; fail(e.message, 'email'); }
  },

  'signin-password': async (form, data) => {
    const d = draft();
    if (d.busy) return;
    const email = emailFrom(data);
    const password = String(data.get('password') || '');
    d.email = email;
    if (!EMAIL.test(email)) return fail('Enter an email like you@school.org.', 'email');
    if (!password) return fail('Enter your password.', 'password');
    Object.assign(d, { busy: true, error: null });
    render();
    try { const r = await signInPassword(email, password); countFunnel('auth:signed-in'); signedInNext(r); }
    catch (e) { fail(e.code === 'invalid_credentials' ? 'That email and password do not match. Forgot your password? Use the link below.' : e.message, 'password'); }
  },

  'signin-forgot': async (form, data) => {
    const d = draft();
    if (d.busy) return;
    const email = emailFrom(data);
    d.email = email;
    if (!EMAIL.test(email)) return fail('Enter an email like you@school.org.', 'email');
    Object.assign(d, { busy: true, error: null });
    render();
    try { await sendSignInCode(email); go('code', { purpose: 'reset', email, code: '' }); }
    catch (e) { fail(e.message, 'email'); }
  },

  'signin-code': async (form, data) => {
    const d = draft();
    if (d.busy) return;
    const code = String(data.get('code') || '').replace(/\D/g, '');
    if (!CODE.test(code)) return fail('Enter the code from the email. It is six digits, sometimes more.', 'code');
    Object.assign(d, { code, busy: true, error: null });
    render();
    const making = d.purpose === 'create' || d.purpose === 'guest';
    let r;
    try {
      r = making ? await confirmRegistration(d.email, code, { kind: d.purpose, password: pendingPassword, name: String(app.S.account?.name || app.S.profile?.name || d.canvasName || '') })
        : await signInWithCode(d.email, code);
    } catch (e) { return fail(e.message, 'code'); }
    const password = pendingPassword;
    pendingPassword = '';
    if (making) {
      countFunnel(d.purpose === 'guest' ? 'auth:guest-made' : 'auth:made');
      return signedInNext(r, r.passwordError ? 'Signed in' : 'Your account is ready');
    }
    // Signed in with a code (a forgotten password, or none set): a new one now.
    void password;
    if (r.conflict || r.finish) return signedInNext(r);
    go('password', { purpose: 'reset' });
  },

  // A password set just after signing in, for next time.
  'signin-setpass': async (form, data) => {
    const d = draft();
    if (d.busy) return;
    const password = newPassword(data);
    if (!password) return;
    Object.assign(d, { busy: true, error: null });
    render();
    try {
      await app.cloud.setPassword(password);
      app.signin = null;
      if (!app.S.account?.name) return go('name', { name: '' });
      render();
      toast('Password saved');
    } catch (e) { fail(e.message, 'password'); }
  },

  // The 13-or-older box, for a first Google sign-in that did not come through Create Account.
  'signin-finish': async (form, data) => {
    const d = draft();
    if (d.busy || !consented(data)) return;
    Object.assign(d, { busy: true, error: null });
    render();
    try { const r = await finishRegistration(); countFunnel('auth:made'); signedInNext(r, 'Your account is ready'); }
    catch (e) { fail(e.message, 'consent'); }
  },

  'signin-name': async (form, data) => {
    try { await nameAccount(data.get('name')); app.signin = null; render(); }
    catch (e) { fail(e.message, 'name'); }
  }
};

export const actions = {
  'signin-go': (el) => { if (el.dataset.step === 'create') countFunnel('auth:create'); if (el.dataset.step === 'signin') countFunnel('auth:signin'); go(el.dataset.step || 'start'); },
  'signin-guest': async () => {
    const d = draft();
    if (d.busy) return;
    Object.assign(d, { busy: 'guest', error: null });
    render();
    try { await startGuest(); countFunnel('auth:guest'); app.signin = null; render(); }
    catch (e) { fail(e.message, 'guest'); }
  },
  'signin-resume': async (el) => {
    try { await resumeAside(el.dataset.id); asideWeeks = null; toast('Welcome back'); }
    catch (e) { fail(e.message, 'resume'); }
  },
  'signin-google': async (el) => {
    const d = draft();
    if (d.busy) return;
    const purpose = el.dataset.purpose;
    // Making an account with Google needs the box ticked first, as with an email.
    if (purpose === 'create' && !consented()) return;
    // A guest's (or name-only) week stays its own: Google is added to the guest account.
    const link = purpose === 'create' && app.S.account?.mode === 'guest';
    Object.assign(d, { busy: 'google', error: null });
    render();
    countFunnel(purpose === 'create' ? 'auth:sent' : 'auth:signin');
    try {
      const r = await googleGo(link ? 'link' : purpose, { consented: purpose === 'create' });
      if (r?.became) { countFunnel('auth:guest-made'); app.signin = null; render(); return toast('Your account is ready'); }
      signedInNext(r || {});
    } catch (e) { fail(e.message, 'google'); }
  },
  'signin-skip-password': () => { app.signin = null; if (!app.S.account?.name) return go('name', { name: '' }); render(); },
  'signin-finish-cancel': async () => { await cancelRegistration(); go('start'); },
  'signin-entry-cancel': () => { app.entry?.next?.signOut().catch(() => {}); app.entry = null; app.signin = app.signin?.upgrading ? null : { step: 'start' }; render(); },
  // A code that never arrived, or ran out. What is already typed is kept, and
  // the result is said next to the form: sent, or why not.
  'signin-resend': async () => {
    const d = draft();
    if (d.busy || d.resending || !d.email) return;
    const typed = document.querySelector('.signin-form [name="code"]')?.value;
    Object.assign(d, { resending: true, error: null, code: typed ?? d.code });
    render();
    try {
      if (d.purpose === 'reset') await sendSignInCode(d.email);
      else {
        const kind = await sendRegistrationCode(d.email);
        d.purpose = kind === 'guest' ? 'guest' : 'create';
      }
      d.resending = false;
      render();
      flash('signin-status', `A new code is on its way to ${d.email}. Use the newest one.`, 20000);
    } catch (e) {
      d.resending = false;
      fail(e.message, 'code');
    }
  },
  'signin-cancel': () => { pendingPassword = ''; app.signin = null; render(); },
  'signin-keep': async (el) => {
    const d = draft();
    if (d.busy) return;
    Object.assign(d, { busy: true, error: null });
    render();
    try {
      if (app.entry) {
        const added = await chooseEntry(el.dataset.keep);
        app.signin = null;
        if (!app.S.account?.name) return go('name', { name: '' });
        render();
        return toast(el.dataset.keep === 'both' ? (addedWords(added || {}) ? `Kept both. Added ${addedWords(added)} from this browser.` : 'Kept both. Your account already had everything here.') : 'Signed in');
      }
      await resolvePlanConflict(el.dataset.keep, d.remote || null);
      app.signin = null;
      render();
    } catch (e) { fail(e.message, 'choice'); }
  }
};

/** Opens Create Account (or Sign In) for someone already using Cadence as a
    guest or with only a name: their week stays, and comes along. */
export function openUpgrade(step = 'create') {
  app.signin = { step, upgrading: true, email: app.S.account?.email || '' };
  if (step === 'create') countFunnel('auth:create');
  render();
}
