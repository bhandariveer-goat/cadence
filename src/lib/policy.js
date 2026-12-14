// The last change to the privacy policy that changed what Cadence collects or
// who receives it.
//
// The privacy page promises that people are told about such a change in the
// app ("Changes to this policy"), and Google asks for agreement before its
// users' data is used in a new way. So it is shown once, when the app is next
// opened (and before the assistant next sends anything to an AI company), and
// waits for an OK (views/agent.js). Usage counts (lib/metrics.js) wait for it
// too. Someone who agrees to the terms after this date has already seen it.
//
// scripts/prelaunch_check.py fails while what Cadence collects (claims.lock.json)
// changed after this date, so a change like that cannot ship unannounced: move
// the date and say what changed.

export const POLICY_CHANGE = {
  date: '2026-12-12',
  what: 'You can now use Cadence as a guest, and a guest\'s week is saved to Cadence\'s database under a random ID, with no name or email. Where Cadence offers Google sign-in, Google sends your name, email address and profile picture address. Deleting an account now asks you to type DELETE and show who you are.'
};
