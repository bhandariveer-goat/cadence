# Proposal: restore a plan that was not chosen

Status: built another way (December 2026): the plan not chosen is set aside in this browser for 30 days. See [ACCOUNTS](../design/ACCOUNTS.md). Related: [STATE_AND_SYNC](../design/STATE_AND_SYNC.md).

## Problem

When this device and the account both changed, a screen asks which plan to keep. The
one **not** chosen is discarded and cannot be recovered. A student who taps the wrong
one, or realises an hour later that the other device had the better week, has lost
work with no way back.

## Goal

Nothing the student ever saw is unrecoverable for a short while after a conflict,
without adding a new screen to the normal flow.

## Design

1. **Keep it.** Before applying the choice, store the losing plan on the device in a
   separate key, `cadence.discarded.v1`: the plan (`portable()` form), when it was set
   aside, which side it was (this device or the account), and its `editedAt`. Keep only
   the most recent one, and drop it after 14 days.
2. **Never sync it.** It stays on the device. It is not in `portable()`, so it never
   reaches the account; `claims_check.py` must list the new storage key.
3. **Bring it back.** Account > Preferences gets one row, "Restore the plan you set
   aside (set aside 3 days ago)". It opens a sheet that shows both plans' counts
   (assignments, activities) and asks "Replace your current plan with it?". The current
   plan is itself kept the same way, so the swap can be undone once.
4. **Say so.** After a conflict, the toast reads "Kept the account's plan. The other is
   saved on this device for 14 days." with the same action.

## What it touches

`src/panel/core.js` (`askWhich`, `adoptRemote`, a new `restoreDiscarded`),
`src/lib/store.js` (the key and its expiry), `src/panel/views/account.js` (one row and a
sheet), `scripts/claims_check.py` and `claims.lock.json` (a new storage key), and the
privacy page (one sentence: "a plan you set aside is kept on your device for 14 days").
That sentence is a change to what is stored, so it moves the privacy date.

## Tests

Conflict, choose the account's plan, restore: the device's plan returns and the account
copy is written only by a normal save. A second conflict replaces the kept plan. After
14 days it is gone. It is absent from `portable()`.

## Open questions

- Keep more than one? One is simplest; two would survive a second mistake.
- Should restore merge instead of replace? Merging two whole plans is hard to explain;
  start with replace.
