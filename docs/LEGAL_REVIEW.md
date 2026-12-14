# Legal review: the privacy policy and terms

Checked on December 13, 2026, by Claude (an AI), against the laws below and
against what Cadence's code does. This is a careful review, not advice from a
lawyer. Describe it as "checked against CalOPPA, COPPA and California's laws
for minors", not as "legally approved".

Two documents are reviewed: `privacy.html` (with "The short version" at the
top) and `terms.html`. Every page of the website links to both in its footer,
and the app's sign-up and guest screens link to both before anyone continues.

## Does the policy match the code?

This part is checked by a program, not by reading once. `scripts/claims_check.py`
ties 57 sentences in the privacy policy to the code that makes each one true,
and keeps 18 rules about email whatever the pages say. It also records
everything Cadence stores and every outside address it talks to
(`claims.lock.json`). If that list changes, the check fails until the privacy
policy is reviewed and its date changed. When the change affects what is
collected or who receives it, the check also requires a notice in the app
(`src/lib/policy.js`). The launch check (`scripts/prelaunch_check.py`) runs it,
and the pre-commit hook (`scripts/pre-commit`, installed in `.git/hooks`) runs
the launch check before every commit, so a version whose code no longer
matches its policy cannot be committed without deliberately skipping the hook. `CLAIMS.md` lists each claim beside the code it is
tied to.

Database rules are checked against the live database by
`supabase/accounts_check.sql`, `supabase/ux_check.sql` and
`supabase/forwarding_check.sql`. Each runs its tests
and then undoes them.

## California Online Privacy Protection Act (CalOPPA)

Business and Professions Code 22575 to 22579. Applies to any website that
collects personal information from California residents.

| Requirement | Where Cadence meets it |
| --- | --- |
| Post the policy conspicuously (a link containing the word "Privacy" on the homepage) | The homepage footer link "Privacy", and links in the questions on the homepage; every page's footer |
| Categories of personal information collected | "What goes where" (a table), "What Cadence stores", "What Cadence reads from other services" |
| Categories of third parties it is shared with | "Who else handles your data" (a table of each company, what for, and what it handles) |
| How to review and request changes to your information | "Deleting your data" (Download my data, delete a chat, delete the account); your plan can be changed in the app at any time |
| How users are told about changes | "Changes to this policy": the date changes, and a change to what is collected or who receives it is shown in the app before it applies |
| Effective date | "Last updated" at the top |
| How the site responds to Do Not Track | "Cookies and tracking", paragraph `#do-not-track` |
| Whether other companies may collect information about your activity across sites through Cadence | Same paragraph: no advertising, analytics or tracking scripts from other companies; the pages' Content-Security-Policy (`netlify.toml`) allows only Cadence's own scripts |

## California Privacy Rights for Minors in the Digital World

Business and Professions Code 22580 to 22582. Applies to sites directed to
minors (under 18), which Cadence is.

| Requirement | Where Cadence meets it |
| --- | --- |
| 22580: no advertising of certain products (alcohol, firearms, tobacco and others) to minors | Cadence shows no advertising at all |
| 22581: a registered minor can remove content they posted, or ask for it to be removed | Crew: Delete on your own shared check-ins, and on a leader's own club updates. The database allows deleting only your own ("delete own check-ins", "delete own club posts" in `supabase/schema.sql`), checked live by `supabase/accounts_check.sql` |
| 22581: tell minors how to remove it, and that removal may not remove every copy | Privacy, "What other people can see", paragraph `#removing-what-you-posted` |

## Children's Online Privacy Protection Act (COPPA)

15 U.S.C. 6501 to 6506 and 16 CFR 312. Applies to sites directed to children
under 13, or with actual knowledge of collecting from one.

- Cadence is made for high-school students and says it is not for children
  under 13 (Privacy, "Age"; Terms, "Your account").
- Creating an account requires confirming "I am 13 or older" (it is recorded in
  the `registrations` table, including for a first Google sign-in). Continuing
  as a guest states the same condition before anything is saved.
- If the operator learns a child under 13 is using Cadence, the account and its
  data are deleted (Privacy, "Age"). This is a promise the operator has to keep
  by hand when told.

## Student Online Personal Information Protection Act (SOPIPA)

Business and Professions Code 22584. Applies to sites used primarily for K-12
school purposes and designed and marketed for them. It may apply to Cadence
as a high-school planner, so Cadence follows it:

- No targeted advertising, and no profile of a student built except for using
  Cadence itself: Cadence has no advertising at all.
- Never sells or rents student information: Privacy, "The short version".
- Discloses only as the policy lists ("Who else handles your data").
- Reasonable security: Privacy, "Security"; database rules on every table.
- Deletes on request: "Deleting your data", and the contact address.

## Laws that do not apply now

- **California Consumer Privacy Act (CCPA, as amended by the CPRA)**, Civil
  Code 1798.100 and on. It applies to a "business": over about $26.6 million
  in yearly revenue, or buying, selling or sharing personal information of
  100,000 or more consumers or households, or making half its revenue from
  selling or sharing it. Cadence has no revenue and sells nothing. Look again
  if Cadence ever earns money or passes 100,000 users.
- **Shine the Light**, Civil Code 1798.83. Covers sharing personal information
  for others' direct marketing, which Cadence does not do.

## Email forwarding (added December 14, 2026)

Forwarding sends a student's email, which can be personal and written by
other people, through Cloudflare and Cadence's server. What makes that
acceptable here, and what was checked:

- **Opt-in, accounts only.** Nothing is received until the student turns it on
  and sets up forwarding in their own email account; guests cannot. The
  account holder has confirmed they are 13 or older (COPPA).
- **Minimum kept** (SOPIPA's spirit, and CalOPPA's "what is collected"): the
  email is read in memory, by an AI model on Groq (whose agreement does not
  permit training, with zero data retention on) or by rules, and only up to five
  events per email are saved, with the sentence each came from, the sender's
  name and address and the subject. They are deleted two days after they end.
  `claims_check.py` ties these sentences to the code and the table's columns.
- **Disclosed**: the policy has its own section, the data table a row, and
  Cloudflare and Groq are listed among the companies that handle data. Because who
  receives data changed, `POLICY_CHANGE` moved to December 14 and signed-in
  students are told in the app.
- **Deletion**: Turn off deletes the address and everything found through it;
  deleting the account does the same (the tables cascade).
- **Other people's data**: the emails are from third parties (coaches,
  teachers). Cadence keeps their name, address and one sentence for each
  event, which is what the student needs to judge the event. That is the same
  as the extension's Gmail reading, already disclosed.
- **Not checked by a program**: what Cloudflare does in transit (its own
  terms), and that the live Worker is the file in this repository.

## Duties that are not in the policy but still apply

- **Data breaches**, Civil Code 1798.82: if account emails with their passwords
  (Supabase stores them hashed) or other covered information were exposed,
  affected California residents must be told without unreasonable delay.
- **Reasonable security**, Civil Code 1798.81.5. See "Security" below.
- **Google's API Services User Data Policy** (Limited Use), for Gmail and
  Google Calendar: see `docs/GOOGLE_VERIFICATION.md`.

## The terms

- **No warranty, and limits on liability**, with "to the extent the law allows"
  and "nothing limits rights that cannot legally be limited".
- **Which law applies**: California, write first, then the courts in
  California; the rest still applies if one part cannot be enforced.
- **Minors**: a minor can usually cancel a contract (Family Code 6710), so the
  terms say the law may treat some of them differently for someone under 18.
  Limits on liability are weaker against minors whatever the terms say.
- **Ending your use**: stop at any time, and delete the account as the privacy
  policy describes.

## Security

What is in place:

- Row-level security on every table. Tables the app should not reach directly
  (usage counts, owners, rate limits) have no rules, so only their functions
  reach them. Guests and accounts reach only their own data, checked live.
- Deleting an account needs the word DELETE and a sign-in within ten minutes,
  enforced by the database (`delete_my_account`).
- The pages' Content-Security-Policy allows only Cadence's own scripts, and
  other sites cannot frame Cadence (`netlify.toml`).
- No secret keys in the code: the launch check fails if anything that looks
  like a secret key is in the repository, and it runs before every commit.
- Rate limits on sign-ups, guests, the assistant, check-ins, nudges and posts.

What remains:

- No site can be promised to be impossible to hack. The goal is standard
  protections, tested.
- Supabase's "leaked password protection" (refusing passwords found in known
  breaches) needs Supabase's paid plan. Turn it on if Cadence moves to it.
- Supabase's security scan (December 13, 2026) lists only expected findings:
  tables reached only through functions, functions that check who is asking
  themselves, and rules that name guests on purpose.
