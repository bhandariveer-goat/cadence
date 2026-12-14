# Design: the database and its rules

What is stored on the server and how each table is protected. Code:
`supabase/schema.sql` (the whole schema, safe to run again), checks in
`supabase/usage_check.sql` and `ux_check.sql`, client code in `src/lib/cloud.js` and
`src/lib/sync.js`.

## Goal

One person's data is reachable only by them and by people they chose to share with;
nobody can fill the database or slow it for others; and anyone holding the public
key (it is in every browser) can do nothing beyond what the app does.

## Two layers

1. **Grants** decide whether a role can touch a table at all. The file starts by
   revoking everything from `anon` and `authenticated`, then grants back, by name and
   by column, exactly what the app uses. For example, a check-in is inserted with
   `grant insert (title, kind, color, club_id, minutes, feel, note, at)`, so the
   database, not the client, fills in who made it and when.
2. **Row-level security** (policies) decides which rows. A policy never reads its own
   table (that makes Postgres refuse every request); counts that need that live in
   triggers and functions.

Functions that must read across rows (`my_club_ids`, `is_connected`, `may_nudge`) are
`security definer` with `search_path = public`, and execute rights are revoked from
everyone then granted back by name.

## Tables

| Table | Holds | Who can read it |
| --- | --- | --- |
| `profiles` | A name and colour per account; made by a trigger when an account is made | Yourself, partners, clubmates |
| `planner_state` | The account copy of the plan (`data` jsonb, 5 MB limit) | Only its owner |
| `partnerships`, `invites` | Accountability partners; invite codes (valid 14 days, used once) | The people in them / the inviter |
| `clubs`, `club_members`, `club_posts` | Clubs and classes, their members, the leader's posts | Members |
| `checkins`, `kudos`, `nudges` | Shared check-ins, reactions, nudges | See below |
| `agent_usage`, `agent_usage_total`, `agent_usage_tickets` | The assistant's daily counts | No one directly |
| `join_attempts` | Wrong club codes, to limit guessing | No one directly |
| `usage_events`, `ux_events`, `ux_quota`, `funnel_counts`, `visit_counts` | Anonymous usage data | The owner, as totals, through `insights()` |
| `owners` | Who may call `insights()` | No one directly |

Anonymous accounts (name-only) have a **restrictive** policy on every social table:
they can do nothing but be counted.

### Who sees a check-in

Your partners see every check-in you share. A club sees only check-ins made **for
that club**, and **only while their author is still a member**: leaving or being
removed takes your check-ins out of the club's sight. Nothing stored changes, so
rejoining shows them again. Kudos follow check-in visibility.

### Who may nudge

`may_nudge(other)`: a partner, or the leader of a club the other person is in. Being in
the same club is not enough, or anyone with a class code could message every student in
it under any name.

## Limits

| Limit | Where |
| --- | --- |
| Sizes on every column people write (name 100, note 1000, nudge 300, post 1000, ...) | `*_sizes` check constraints |
| A club's goal: whole times a week 1 to 7, text title, object big day | `clubs_commitment_shape` (`not valid`: old rows untouched) |
| A saved plan at most 5 MB | `planner_state_size` (`not valid`) |
| Per day: 200 check-ins, 300 nudges (20 to one person), 50 posts, 100 invites, 20 new clubs | `limit_per_day()` trigger, `create_club` |
| 20 wrong club codes a day | `join_club` |
| Anonymous usage: 3,000 rows per install per day, 100,000 interaction rows and 20,000 usage rows per day, 500,000 rows in each table | `record_events`, `record_usage` |

## The assistant's counting

`bump_agent_usage(is_step)` runs before every model request. It inserts the day's row
if missing, then **locks it while it is read**, so two requests at the same moment are
counted one after the other. (Reading without the lock let concurrent requests refund
more than they counted and reset a limit.) A question that was counted gets a ticket;
`refund_agent_usage(ticket)` gives it back (within two minutes) when the student
received nothing usable. Steps (a model's follow-up calls) are allowed up to six per
question asked that day. Day boundaries are midnight Pacific time. Counts are not
tied to accounts by a foreign key on purpose: deleting and re-creating an account does
not reset the day.

## Leaving

`delete_my_account()` removes the account; everything referencing it cascades. A
trigger on `profiles` (`hand_over_clubs`) runs for **every** way an account can be
removed: a club the person leads passes to the member who joined earliest; a class
(whose leader is a teacher), or a club with no one else, is removed. A leader cannot
delete their own membership directly; they leave through `leave_club()`, which hands
the club over first.

## Changing the schema

`schema.sql` can be run again at any time. Apply it by running the whole file in the
Supabase SQL editor (or as one migration). It never touches stored data. When adding
a column people write, add a size check, a column grant and a test.

## Intended versus actual

| Intent | Today |
| --- | --- |
| An invite can be withdrawn; wrong invite codes are counted like wrong club codes | Neither. See [proposal](../proposals/INVITE_MANAGEMENT.md) |
| Real concurrency is tested | The schema was run against a real Postgres, and each rule was exercised, but not under concurrent load |

## Tests

`ux_check.sql`, `usage_check.sql` and `accounts_check.sql` run in the SQL editor and undo themselves. The
audit's checks (each rule above, and the same checks failing on the old schema) were
run in blocks that end in an error on purpose, so nothing is kept.

## Accounts and guests (December 2026)

See [ACCOUNTS](ACCOUNTS.md) for the flows.

- `registrations` (one row per account, written only by `complete_registration()`):
  the account confirmed 13 or older and agreed to the terms. Accounts that had a
  confirmed email before the table existed were added to it.
- `registered_account()`: a registered account (a row there, or an email identity,
  which older copies of Cadence only made after the box was ticked). Every Crew
  table's restrictive policy now asks for it, so a guest, or an account Google made
  that has not confirmed, reaches none of them.
- `planner_state` lets a guest (an anonymous account) keep its own row: the policy
  "guests and registered accounts". `guest_plan_limits` keeps a guest's week under
  1 MB, caps new guest weeks at 3,000 a day, and tidies now and then.
- `tidy_accounts()`: removes guests unused for 180 days (30 without a week), judging
  use by the last session renewal and the last save. Supabase does not move
  `last_sign_in_at` when a session is renewed, so it alone would remove active guests.
- `delete_my_account(confirmation)`: deletes only with `'DELETE'` and, for an account,
  only within ten minutes of signing in (the token's `amr`). A guest has only the word.
  It reads whether the account is anonymous from `auth.users`, not the token, so an old
  guest token cannot skip the check once the account has an email.
- `report_day()`: the Pacific calendar day every count is dated by
  ([ANALYTICS](ANALYTICS.md)).

