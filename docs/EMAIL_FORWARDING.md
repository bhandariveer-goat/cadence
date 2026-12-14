# Email forwarding

A student turns it on under **Calendars** and gets an address of their own,
like `3f9a0c1b2d4e@cadencestudy.com`. They set Gmail (or any email account) to
forward email to it. Each email then goes:

```
their email account ──forward──▶ Cloudflare Email Routing (cadencestudy.com)
        ──▶ cloudflare/email-worker.js ──POST──▶ /api/inbound-mail (netlify/functions/inbound-mail.mjs)
        ──▶ src/lib/forwarded.js: read in memory, events found by an AI model on Groq (rules if it cannot), each checked against the email
        ──▶ Supabase deliver_forwarded_mail: only the events are saved
        ──▶ the app fetches them (src/panel/forwarding.js) and draws them as From email
```

The email itself is never saved or logged by Cadence. The AI model needs
`GROQ_API_KEY` and `GROQ_RETENTION=zero` in Netlify, with Zero Data Retention
on in Groq's console; without both, only the rules read the email. On Groq's
free plan the per-minute limit is small, so a burst of emails is partly read
by the rules. The privacy
policy section is "Email you forward to Cadence"; `scripts/claims_check.py`
checks the code against it (forwarding-read-not-kept, forwarding-kept-and-deleted,
forwarding-accounts-only).

## The pieces

| Piece | File | What it does |
|---|---|---|
| Mail service | `cloudflare/email-worker.js` | Receives every email to `*@cadencestudy.com`, passes it to the site with the secret. Refuses unknown addresses (404), emails over 512 KB, and a 101st email in a day. |
| Server function | `netlify/functions/inbound-mail.mjs` | Checks the address and secret with the database, reads the email, saves only events or the confirmation code. |
| Reading | `src/lib/forwarded.js` | MIME to text using the Gmail reader's rules (`sources/gmail.js messageText`), plain text before HTML; events by `mailEvents.js` rules in the student's time zone; Gmail's confirmation code. |
| Database | `supabase/schema.sql`, "email forwarding" | `mail_inboxes`, `forwarded_events`, `mail_delivery_key`, and the functions that change them. |
| App | `src/panel/forwarding.js`, `views/calendars.js` (forwardCard) | Turn on, the address and steps, the code, Check now, Turn off. Events every 10 minutes while a page is open. |

The database rules are checked against the live database by
`supabase/forwarding_check.sql` (guests refused, students see only their own,
nothing goes in without the key, Turn off and deleting the account remove
everything). It runs and then undoes itself.

## Setting it up (once, by the owner)

You need: the Cloudflare account that holds cadencestudy.com's DNS, and the
Supabase dashboard. Nothing here is typed into chat; the secret goes only into
Cloudflare and Supabase.

1. **Make the secret.** In Terminal run `openssl rand -hex 32` and copy what it
   prints. Keep it in your password manager.
2. **Supabase:** SQL Editor, run (with your secret in the quotes):
   `select set_mail_delivery_key('PASTE-THE-SECRET');`
3. **Cloudflare, the Worker:** Workers & Pages → Create → Worker. Name it
   `cadence-mail`, deploy the sample, then Edit code, replace everything with
   `cloudflare/email-worker.js`, and Deploy. Then Settings → Variables and
   Secrets → Add: type **Secret**, name `MAIL_KEY`, value the secret.
4. **Cloudflare, Email Routing:** open cadencestudy.com → Email → Email Routing
   → Get started / Enable. Let it add its MX and TXT records (it must, or
   nothing arrives). Then Routing rules → **Catch-all address** → Edit →
   Action **Send to a Worker** → `cadence-mail` → Save, and make sure the
   catch-all is **enabled**.
5. **Test it** (below).

Until step 4 is done, an address made in the app receives nothing: the app
works, but no email arrives.

## Testing it live

1. Sign in to Cadence with an account (not a guest), open Calendars, and press
   **Get my Cadence address**. Copy it.
2. From any email account, send a plain email to that address with the
   sentence `Practice is moved to Thursday from 4:30 pm to 6 pm.`
3. In Cadence press **Check now**. "Last email" should say just now, and the
   event should be on Thursday, labelled From email.
4. In Gmail: Settings → See all settings → Forwarding and POP/IMAP → Add a
   forwarding address → paste the address. Within a minute **Check now**
   shows Gmail's confirmation code; type it into Gmail and press Verify.
5. **Turn off** should make the address refuse email (the sender gets a
   bounce) and remove the events.

If nothing arrives: Cloudflare → Email Routing → Activity log shows whether
the email was received and what the Worker did. Workers → `cadence-mail` →
Logs shows errors (the Worker logs nothing about the email itself, only
failures it throws).

## Limits and known gaps

- School Google accounts often block forwarding to outside addresses; the
  option is then missing in Gmail. A personal account works.
- Only new email is forwarded, not email already in the inbox.
- HTML-only emails are read with their tags removed, since the server has no
  browser to tell which parts are hidden; a plain-text copy is always
  preferred when the email has one.
- Anyone who learns a student's address can send it email that becomes
  events. The address is 12 random characters, the student sees each event
  with its sender and sentence, and can delete it or turn forwarding off
  (which retires the address; turning it on again makes a new one).
- An address takes 100 emails a day; the 101st is refused until midnight UTC.
