# Cadence documentation

Start with the [project README](../README.md), then [ARCHITECTURE](ARCHITECTURE.md).

| | |
| --- | --- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | The shape of the system, the plan's data, one change end to end |
| [design/](design/) | One design doc per subsystem: planner, state and sync, accounts and guests, assistant, extension and Canvas, integrations, database, analytics, privacy checks |
| [EMAIL_EVENTS_SPEC.md](EMAIL_EVENTS_SPEC.md) | Events found in email (plan and wording in the neighbouring files) |
| [ui/UI_SPEC.md](ui/UI_SPEC.md) | What every screen contains and how each control responds |
| [../DESIGN.md](../DESIGN.md) | Visual design rules |
| [proposals/](proposals/README.md) | Designs for things not built yet |
| [ROADMAP.md](ROADMAP.md) | Known bugs and future features, in priority order |
| [GOOGLE_SIGN_IN.md](GOOGLE_SIGN_IN.md) | What the owner switches on for guests and Google sign-in |
| [GOOGLE_VERIFICATION.md](GOOGLE_VERIFICATION.md) | Getting Google's approval to read Gmail and Calendar |
| [VALUE_PROPOSITION_AND_FTUE.md](VALUE_PROPOSITION_AND_FTUE.md) | Who Cadence is for, the first-run experience, how both are measured |

Each design doc has the same parts: **Goal**, **how it works**, and an **Intended versus
actual** table that says where the code does not (yet) do what it was meant to.
