# Design: saving, and syncing to the account

How the plan is kept on the device and copied to the account without losing
changes. Code: `src/lib/store.js`, `src/lib/cloud.js`, and `settle`, `save`,
`adoptRemote` and `persist` in `src/panel/core.js`.

## Goal

A student's plan survives closing the browser, several open tabs, the extension's
background worker and a second device, and **no change is lost without the student
being asked**. Sync must never overwrite a plan silently, and signing out in one
place must stop every other place from saving to the account.

## Saving on the device

The plan is one JSON object (see [ARCHITECTURE](../ARCHITECTURE.md#the-plan-state))
stored under `cadence.state.v1` (`cadence.demo.v1` for the sample week; the two
never mix). Inside the extension that is `chrome.storage.local`; on the website,
`localStorage`.

**Every change goes through `update(fn)`** in `store.js`, which:

1. takes the browser-wide lock `cadence-state` (Web Locks), so the panel, other
   tabs and the worker never read, change and write at the same moment;
2. loads the stored plan (`loadState`), applies `fn`, and saves;
3. returns the new plan.

`loadState` passes what it read through `normalize()`: a saved plan is laid over a
copy of `DEFAULT_STATE`, and any section of the wrong type is replaced by its
default. A plan with an odd shape therefore still opens. `normalize` clones the
defaults, so a change to one plan can never change the defaults for another.

`STATE_SCHEMA` is a number carried in every plan. A plan saved by a **newer**
Cadence is neither adopted nor written over by an older one.

`persist(fn, opts)` in `core.js` wraps `update`: it can recompute the schedule
(`recalc`), mark the change as made by a person (`edit`, which moves `editedAt`),
and queue a push to the account.

## The account copy

One row per account in `planner_state` (see [DATABASE](DATABASE.md)). It holds
`portable(plan)`: the plan without device-only parts (sources, sign-ins, the
choice to add blocks to Google Calendar, sync bookkeeping). `cloud.js` talks to
Supabase with a small client of its own and keeps the session.

Two timestamps matter:

- `editedAt`: the last change a **person** made on this device. Syncs compare it.
- `cloud.seenAt`: the account's version this device last matched.

## Deciding what to do: `settle`

`settle()` runs the whole decision, serialised (`queue`, under the lock
`cadence-sync`). It always starts by reloading the plan from storage, because
another page may have changed it.

```
signed out, or stored account is not this page's account?  → stop (follow the stored account)
account row empty, or exactly where this device last saw it:
    nothing unsaved  → done
    unsaved          → save, naming the version it expects
account holds a version this device has not seen:
    saved by a newer Cadence          → say so; take nothing, write nothing
    this device never matched before:
        account empty                 → save this device's plan
        both have real work           → ask which to keep
    this device has unsaved changes   → ask which to keep
    otherwise                         → take the account's plan
```

A save is accepted only **over the version it names** (`expect`). If the account
moved first, the save is refused and `settle` looks again (at most three times).

### The cases the design exists for

| Case | How it is handled |
| --- | --- |
| Two tabs edit within the save delay | The second tab reloads the stored plan under the lock before adopting anything; the first tab's change is never overwritten |
| A save reached the account but its reply never came back | Before each save the device records what it sent (`sentAt`, and a content print `planPrint`, a canonical JSON hash). If the account holds exactly that, it is this device's own version, not another device's change |
| A device whose first save never arrived | It has no `seenAt`. It is never told to "take the newest": it is asked, unless one side is empty |
| Signing out in one tab | `save` and `settle` check the stored account every time; the other tab lets go of its session and saves nothing |
| An Undo on screen when another device's plan is taken | The undo stack is cleared (`adoptRemote`), so it cannot revert the other device's changes everywhere |
| Two tabs refreshing the sign-in | Supabase accepts a refresh token once; the refresh runs under the lock `cadence-auth` and a newer stored session is used first, so one tab never signs the others out |

### "Which plan?"

When both sides have changed, the student chooses; nothing is overwritten first.
The choice not taken is not kept (see [Intended versus actual](#intended-versus-actual)).

## Sign-in

An email account is made with a code Supabase emails, then a password. A name-only
account is kept in the browser. A sign-in link is accepted only for the account
already signed in, or for an address a code was just asked for in this browser
(`cloud.linkAsked`, one hour). Otherwise a link from someone else would sign this
browser in to their account and upload the local plan into it.

Errors from the server are shown in plain words (`restMessage`); the raw text is
kept on the error for debugging.

## Intended versus actual

| Intent | Today |
| --- | --- |
| Whichever plan is not chosen can be recovered | It is discarded. See [proposal](../proposals/RESTORE_DISCARDED_PLAN.md) |
| One account keeps its plan safe from another device's mistakes | Edits are compared as a whole plan, not field by field, so a conflict is all-or-nothing |
| Real-time sync | Sync runs on open, after a change (with a short delay), and on a timer; two open devices can differ for a moment |

## Tests

`scripts/sync_test.js` drives all of the above with a stand-in for Chrome's storage
and a stand-in account that answers like the real one: several pages at once, a
lost answer, two saves in the same millisecond, a newer schema, odd shapes, sign-out
in another tab, and sign-in links.
