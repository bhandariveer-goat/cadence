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
  date: '2026-12-14',
  what: 'You can now forward email to your own Cadence address. If you turn it on, Cloudflare receives that email for Cadence, an AI model run by Groq reads it to find events (Groq may not train on it and does not store it), and only the events are saved in your account. The email itself is not saved.'
};
