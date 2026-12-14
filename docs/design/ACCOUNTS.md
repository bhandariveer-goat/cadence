# Design: accounts, guests, and leaving

How someone starts using Cadence, how a guest becomes an account without losing
anything, and how signing out and deleting are kept apart. Code:
`src/panel/views/signin.js` (the screens), `src/panel/core.js` (what each one does),
`src/lib/cloud.js` (the calls to Supabase), `src/panel/views/manage.js` (sign-in
methods and deletion), `src/lib/merge.js` (putting two plans together) and
`supabase/schema.sql` (`registrations`, `delete_my_account`, the policies).

## Goal

- Someone new can plan a week in one press, without an email, and it is saved.
- Creating an account, signing in and going on as a guest are three different things,
  each with its own button and screen.
- Becoming an account never copies a plan when it can keep the same one.
- Signing out never deletes anything from an account. Deleting takes several
  deliberate steps and proof of who is asking, checked by the database.

## Kinds of account

`app.S.account.mode` says which:

| mode | Who | Where the plan is |
| --- | --- | --- |
| `none` | Nobody yet: the start screen | Nowhere |
| `guest` | Pressed Continue as Guest | This browser, and a row in `planner_state` owned by a Supabase anonymous account |
| `cloud` | Has an account (email and password, Google, or both) | This browser, and that account's row |
| `local` | Started with only a name before guests existed, or uses a copy with no database | This browser only |
| `demo` | The sample week | Its own storage, never saved anywhere |

`keepsCopy(account)` in `core.js` is true for `guest` and `cloud`, and is what sync asks.
`local` plans are never uploaded without the person choosing to: they were told their
plan stays in this browser.

## The screens

```
start ── Create Account ──> create ──> code ──> name ──> setup
  │                           └─ Continue with Google ─> (Google) ─> setup
  ├───── Sign In ──────────> signin ─────────────────────> Today
  │                           ├─ Forgot password? ─> forgot ─> code ─> password
  │                           └─ Continue with Google ─> (Google) ─> Today, or finish
  └───── Continue as Guest ─────────────────────────────> setup
finish    a first Google sign-in that did not come through Create Account
conflict  this browser and the account both hold a plan
```

On the website each of `start`, `create`, `signin` and `forgot` has an address
(`/app?start=create`), so the homepage can link straight to it and the browser's Back
button works. Inside Canvas the address is left alone.

## Registering

An account is **registered** once the person has confirmed they are 13 or older and
agreed to the terms. The database keeps that in `registrations`
(`user_id`, `confirmed_at`, `policy`), written only by `complete_registration()`.

- **Create Account** has the box on the form. Nothing is sent, and Google is not
  opened, until it is ticked.
- **Signing in never asks.** A returning account has a row already.
- **A first Google sign-in from the Sign In screen** comes back with no row, so the
  `finish` screen asks before anything is saved. Cancelling deletes the account Google
  just made.
- The policies on every table require it for an account that has only Google, so the
  step cannot be skipped by calling the API. An email account made by an older copy of
  Cadence ticked the box there, and that copy does not report it, so it is let through
  and recorded the next time a current copy opens.

## Guests

Pressing **Continue as Guest** saves `mode: 'guest'` at once, so it works offline.
`ensureGuest()` then makes a Supabase anonymous account (one page at a time, under a
lock) and the plan is saved to it like any other. If that fails (no connection, or the
limit on new guests from one network) it is tried again on the next save, when the page
is shown, and once a minute, no more than every five minutes after a refusal.

A guest's session lives only in this browser. Nothing else can open that plan, which is
why the app offers an account: once, in a small card that does not cover the page, when
the first assignment or activity exists. **Maybe Later** puts it away for a week, and a
second time for good.

Guests reach `planner_state` only, and only their own row. Every other table still
refuses anonymous accounts, so Crew needs an account.

A guest's account is removed after 180 days without use, or 30 days if it never held a
plan. "Use" is the later of its last token renewal and its last save: Supabase does not
move `last_sign_in_at` when a session is renewed, so that date alone would remove people
who open Cadence every day. If the browser comes back later, its own copy of the plan
is saved to a new guest account.

## Guest to account

**The same Supabase user becomes the account**, so the plan's row does not move and
nothing can be duplicated:

1. `PUT /auth/v1/user {email}` with the guest's session. Supabase emails a code.
2. `POST /auth/v1/verify {type: 'email_change'}` with the code. The user keeps its ID,
   gains the email and stops being anonymous.
3. `PUT /auth/v1/user {password}`, then `complete_registration()`.

With Google it is `GET /auth/v1/user/identities/authorize`, which links the Google
identity to the same user.

What can go wrong, and what happens:

| When | Result |
| --- | --- |
| Step 1 fails, or the code is wrong | Still a guest, nothing changed |
| Step 2 worked but the answer was lost | The next token renewal comes back with an email. `settleIdentity()` notices and finishes the change |
| Step 3 fails | Signed in. The password screen asks again; the registration is retried at the next open |
| The email already has an account | The guest is told, and can sign in to it and bring this week along (below) |
| The guest's session is gone | Registers as new, and this browser's plan is saved to the new account |

**Signing in to an account that already exists**, from a browser with a plan of its own,
is the one case where two plans meet. The person chooses: **keep both**, the account's,
or this browser's. Keeping both is `mergePlans()`: the account's plan plus whatever only
this browser has. The same assignment (same Canvas ID, or the same title, course and
due date) and the same activity (same name, kind and times) are joined, not doubled, and
running it twice changes nothing.

The guest's own copy is kept until the account has the result. Only then is the guest
account deleted, and if that fails it is tried again at the next open.

## Signing out

A button at the top of Account. It says what happens and asks once.

- **An account**: unsaved changes are saved first; if they cannot be, it says so before
  anything is lost. Then this browser forgets the plan and the chats. Nothing is removed
  from the account.
- **A guest or a name-only plan**: the plan is **set aside** in this browser
  (`cadence.aside.v1`), not erased, and the start screen offers it back. Signing out of
  something that has no other way in must not be how it is lost.

## Deleting an account

On its own screen, reached from Account > Manage account, never beside Sign Out:

1. A page that says what is deleted, what is not, and that it is permanent.
2. Type `DELETE`, and prove it is you: the password, an emailed code, or Google again.
3. Press **Permanently Delete My Account**.

The database checks it again. `delete_my_account(confirmation)` refuses unless it is
given `DELETE` and the session was signed in to within the last ten minutes (the `amr`
times in the token, which renewing a session does not move). A guest has nothing to sign
in with again, so for a guest only the word is checked.

It is one statement (`delete from auth.users where id = auth.uid()`), so it happens
completely or not at all; everything else goes by `on delete cascade`. Saving is stopped
first and run in the same queue, and a save that arrives late from another device is
refused, because its account no longer exists. If the answer is lost, the app asks
whether the account still exists before it says anything.

## Google sign-in

Supabase's Google provider, with PKCE: the browser keeps a secret
(`sessionStorage`) whose hash goes out with the request, and the code that comes back is
useless without it. On the website the page goes to Google and back; in the extension
Chrome opens a window (`identity.launchWebAuthFlow`).

Supabase joins a Google sign-in to an existing account with the same verified email, so
it does not make a second one. The button appears only when `googleSignIn` is true in
`src/config.js`, which stays false until the steps in
[GOOGLE_SIGN_IN](../GOOGLE_SIGN_IN.md) are done and tried.

## Intended versus actual

| Intended | Actual |
| --- | --- |
| A guest's week on every device | Only in the browser it was started in, until they make an account. The website and the extension in one browser are two guests |
| Deleting reaches every device | Other devices stop syncing at once, and keep their own copy until the person signs out there |
