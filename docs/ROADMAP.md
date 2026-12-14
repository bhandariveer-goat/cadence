# Roadmap: known bugs and future features, in priority order

Updated 2026-12-13. This is the current list. `AUDIT_REPORT.md` section J is
the record of what was open after the December 6 audit.

- **P1**: students are affected now, or a promise is not live yet.
- **P2**: worth doing soon.
- **P3**: small, rare, or waiting on something outside the code.

## P1

| # | What | Why | Next step |
| --- | --- | --- | --- |
| 1 | The school web filter blocks cadencestudy.com, and school Google accounts cannot sign in | Most students use school devices and accounts | Ask school IT to allow the site and trust the "Cadence sign-in" app, in one request |
| 2 | Confirm two reported problems are gone: buttons that could not be clicked, and the assistant not moving events the way it was asked | Reported by users; not yet confirmed with them | Ask them to try again, and write down the answer |
| 3 | Few people who see the start screen make an account, and few come back (1 of 6 browsers the next day, on December 13) | The product only helps if it is used again | Watch the sign-up steps on Insights with the new screens, and ask three students where they stopped |

## P2

| # | What | Why | Next step |
| --- | --- | --- | --- |
| 4 | Upload extension 0.5.1 and try Google sign-in inside it | Built, not yet tried in the real extension | Chrome Web Store dashboard |
| 5 | Gmail for more than 100 students needs Google's review, or a school admin's trust | Limit on unverified apps | `GOOGLE_VERIFICATION.md` |
| 6 | A rescheduled event whose email does not name the old date leaves the old one in place; a cancellation under a different subject does not remove it | Wrong events on the calendar | [Proposal](proposals/CHANGE_EMAIL_LINKING.md) |
| 7 | An invite cannot be withdrawn | Codes work once and last 14 days, so the risk is small | [Proposal](proposals/INVITE_MANAGEMENT.md) |
| 8 | Test more of the least covered screens: Calendars (40%), Create (42%), Insights (49%), the assistant panel (52%), Crew (54%) | Bugs there would be found by students first | Extend `scripts/views_test.js` |

## P3

| # | What | Note |
| --- | --- | --- |
| 9 | Google shows the sign-in screen with the database's address, not "Cadence" | Fixed by verifying the branding once the domain is owned in Search Console |
| 10 | Passwords known from breaches are accepted | Supabase's check needs its paid plan |
| 11 | Some email phrasing is misread: a zone spelled out ("7 pm Eastern"), two times in one sentence, more than 5 events in one email | `AUDIT_REPORT.md` section J |
| 12 | Events left on an old Google calendar by an earlier version stay there | Cadence never recorded where it wrote them |
| 13 | Canvas cleanup only removes work from complete lists (first 10 courses) | `AUDIT_REPORT.md` section J |
| 14 | Three usage records are dated December 14 by the old code | Insights counts them a day late |
| 15 | Daily database limits suit Cadence's current size | Raise them in `supabase/schema.sql` as it grows |

## Features not built yet

| Feature | Design |
| --- | --- |
| A teacher's view of how a whole class is doing | [Class overview](proposals/CLASS_OVERVIEW.md) |
| A paid plan, if the assistant's cost grows | [Paid plan](proposals/PAID_PLAN.md) |
