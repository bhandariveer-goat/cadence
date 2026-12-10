# Design: keeping the privacy promises true

How the privacy page and the code are kept in step. Code: `scripts/claims_check.py`,
`claims.lock.json`, `CLAIMS.md`, `src/lib/policy.js`, `scripts/prelaunch_check.py`.

## Goal

Every sentence the privacy page says about what is collected, kept and sent is true
of the code, **and stays true** when the code changes.

## How

1. **`claims_check.py` holds a proof for each promise.** A proof reads the shipped code
   and returns a reason if the promise no longer holds. Examples: "events found in
   email never reach an AI model", "Google's sign-in is held in memory, never stored",
   "anonymous usage data sends only a random ID with counts and names from Cadence's
   own code". `CLAIMS.md` is generated: each promise next to the code that keeps it.
2. **A self-test breaks the code on purpose.** `claims_check.py --selftest` makes
   copies of the code with a promise deliberately broken and checks that the right
   proof fails. A check that cannot fail proves nothing.
3. **The data surface is locked.** `claims.lock.json` records everything Cadence stores
   or talks to: storage keys, outside hosts, database tables and added columns, what is
   copied to the account (`portable()`), and which websites may talk to the extension.
   When any of it changes, the check fails until `privacy.html` is updated, **its date
   changes**, and `--accept` records the new surface. `--accept` refuses if the date
   did not change. The site's own address is recorded as "the site itself" so moving
   domains is not mistaken for a new recipient.
4. **People are told.** If a change affects what is collected or who receives it,
   `src/lib/policy.js` moves its `date` and says what changed. The app shows it once,
   when next opened and before the assistant next sends anything to an AI company, and
   waits for an OK. The launch check fails if the lock changed after that date.

## What the check covers

- The data surface above, as a fingerprint.
- That nothing found in email reaches the assistant, the server, Google Calendar or the
  account.
- That the sign-in for Google and Gmail is never written to storage or the plan.
- That background work never opens a Google sign-in window.
- That usage data carries no content, position or email.
- That a change in who receives what is announced in the app first.

## Limits

The check proves the code matches what the page says; it cannot prove the page says
everything a lawyer would want. Anything a person types into a free-text box and sends
to an AI company is covered by the page's wording, not by a proof.

## Working with it

```bash
python3 scripts/claims_check.py              # do the promises hold, and has the surface changed?
python3 scripts/claims_check.py --selftest   # do the checks catch deliberate breaks?
python3 scripts/claims_check.py --accept     # record a reviewed change (privacy page date must have changed)
python3 scripts/claims_check.py --markdown   # rewrite CLAIMS.md
python3 scripts/prelaunch_check.py           # all 264 launch checks
```
