# Proposal: link a change email to its event when it names no old date

Status: not built. Related: [EMAIL_EVENTS_SPEC](../EMAIL_EVENTS_SPEC.md).

## Problem

An email that moves an event ("the debate tournament has been postponed to Saturday,
January 9") is matched to the event it replaces only when it names the old date, or the
two dates are within 7 days. A postponement further out, with no old date, leaves the
old event blocking time next to the new one. Linking them by guess could delete a real
event.

## Design

Never delete on a guess. When a new event from the same sender, with the same kind and
a similar title, has no matching old date, treat it as a **candidate replacement**:

1. Keep both events.
2. On the new event's detail sheet add one line: "This may replace **Debate tournament,
   Dec 12**." with two buttons, **Yes, replace it** and **No, keep both**.
3. The answer is remembered (`mail.links`), so it is not asked again, and a "Yes" is a
   normal deletion with Undo.

Candidate rules: same sender, same kind (`sameKind`), title similarity after dropping
change words (`matchTitle`), the old event within 30 days, and the new one later than
the old. At most one candidate per event.

## What it touches

`src/lib/mailEvents.js` (candidate search in `merge`), `src/panel/views/mail.js` (the
line and buttons), `docs/EMAIL_EVENTS_SPEC.md`, tests in `mail_events_test.js`.

## Privacy

Everything stays on the device. The question and the answer are never sent anywhere,
and the events remain hidden from the assistant.

## Open questions

- Should "No" also stop the same two events being offered again after a rescan? Yes:
  key the answer on both events' content keys.
