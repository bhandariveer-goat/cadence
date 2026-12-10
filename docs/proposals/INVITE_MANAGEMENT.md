# Proposal: invite management

Status: not built. Related: [DATABASE](../design/DATABASE.md).

## Problem

1. An accountability-partner invite cannot be withdrawn once created; it lives until it
   is used or ages out after 14 days.
2. A wrong invite code is not counted the way a wrong club code is, so an invite code
   could be guessed by trying many (the codes are about 10^12, which makes this
   impractical, but the club path is held to a stricter standard).

## Design

**Withdraw.** Crew shows the student's open invites ("Invite code ABCD-1234, sent 2 days
ago") with a **Withdraw** button.

- Database: `grant delete on invites to authenticated;` and a policy
  `for delete using (owner = (select auth.uid()))`.
- Client: `sync.withdrawInvite(code)`; the list comes from the invites the student can
  already read.

**Count wrong codes.** `accept_invite` stops raising on a wrong code. Like `join_club`
it records the attempt in `join_attempts`, returns `null`, and the 20-a-day limit is
shared across both. `sync.acceptInvite` throws "That invite code is invalid, already
used, or more than two weeks old" when it gets `null`.

## Compatibility

Extensions already installed treat an error from `accept_invite` as failure and a
result as success. Returning `null` for a wrong code would, in an old extension, be read
as success and show a partner with no name. Ship the **client first**, handling both,
and change the function only once the new extension is the one most people have.

## What it touches

`supabase/schema.sql`, `src/lib/sync.js`, `src/panel/views/crew.js` (the list and the
button), tests in `sync_test.js`, and a live check in a rolled-back block.

## Open questions

- How many open invites per person? The database already caps 100 created a day.
