# UI and interaction specification

What each screen looks like, what is on it, and how every interactive element
responds. **Visual rules** (colour, type, spacing, dark mode) are in
[DESIGN.md](../../DESIGN.md); this file is about structure and behaviour. Code:
`src/panel/shell.js`, `app.js`, `ui.js`, `views/*.js`. Controls are named by their
`data-act` attribute so a tester can find them.

## Principles

1. **One thing per screen.** Today answers "what do I do now". Every other detail
   is one tap deeper.
2. **Show the work.** Anything Cadence changes by itself is listed, with a way back.
3. **Nothing moves unless the student acts.** The only self-moving thing in the
   product is the homepage's live demo (`autoplay.js`).
4. **Plain words.** Sentence case, verbs on buttons ("Start block", "Check in"), errors
   say what happened and what to do.
5. **No sample data in a real account.** The demo has its own storage and a bar that
   says so.

## The frame (every screen)

`shell.js mountShell` draws, in order: a **skip link** ("Skip to the page"), the
**demo bar** (only in the demo: "You are looking at a demo with sample data. Nothing
here is yours." and "Start with your own week"), the **header**, then the body:
`main`, the **tab bar**, a **side pane** and the **assistant**.

| Header control | Behaviour |
| --- | --- |
| Brand (mark and "Cadence") | Identifies the page; not a button |
| Search `⌘K` | Opens the command palette (hidden until setup is done) |
| Ask Cadence | Opens or closes the assistant. `aria-pressed` shows its state |
| Streak chip (a flame and a number) | A toast says how many days in a row the student has shown up |
| Refresh from Canvas | Only inside Canvas. Spins while it works; a toast says how many came in |
| Theme | Switches light and dark (kept in the browser, not synced) |
| Avatar | Opens Account |
| Close | Only inside Canvas. Closes the panel |

**Tabs**, in order: **Today, Calendar, Activities, School, Crew**. The current tab has
`aria-current="page"`. A tab shows a dot when something needs a look (Crew: a nudge
or new activity from a partner). Opening a tab clears any detail screen above it
(the "back" stack) and starts it at the top.

### Layout tiers (`ui.js`)

| Width | Layout |
| --- | --- |
| under 768 px (phone, and the panel inside Canvas) | One column; the tab bar is at the bottom; the assistant covers the screen when open |
| 768 to 1179 px | One wide column; the tab bar on top; the assistant slides in over the page |
| 1180 px and up | Page column plus a **side pane** (a calendar's week summary, "Start these first") and the assistant **docked beside** the page |

### Shared behaviours

- **Sheets.** Choices and forms open as one modal `<dialog>`: a heading, a short lead
  sentence, the fields, and buttons (the primary action on the right, "Cancel" or
  "Go back" on the left). Escape and a click outside close it and answer "cancelled".
  Only one is open at a time; a second request waits for the first.
- **Toasts.** A short message at the bottom (`role="status"`, announced politely). It
  goes after about 3 seconds, 8 seconds if it carries a button. Hovering or focusing
  it keeps it. A toast with **Undo** keeps working until the plan is edited again.
- **Undo.** Anything that can lose work (removing an activity, finishing a task,
  clearing imports, the assistant's changes) shows a toast with Undo that restores the
  whole previous plan (`undoTo`). Undo is withdrawn when another device's plan is
  taken, because it would revert that device's changes.
- **Empty states** say what the place is for and offer the action ("Add an activity").
- **Loading** shows a skeleton card (`aria-busy`), never a spinner on its own.
- **Errors** are plain sentences on the screen they happened on (a warm-coloured card
  or a toast), never a code. The raw reason is kept for debugging only.
- **Forms** validate on submit; the first problem is put beside its field and focused
  (`data-error`). A form cannot be sent twice at once.
- **Keyboard.** Every control is a real button or link. Keys (ignored while typing or
  inside a dialog, and only after setup):

| Key | Does |
| --- | --- |
| `⌘K` / `Ctrl+K`, `/` | Search and commands |
| `A` | Ask Cadence |
| `Q` | Add an assignment (opens School, focuses the box) |
| `C` | Check in on an activity |
| `N` | Start the next block |
| `T`, `L`, `V`, `S`, `R` | Today, Calendar, Activities, School, Crew |
| `←` `→` | Previous and next week on the Calendar (0 to 3 weeks ahead) |
| `?` | List all shortcuts |

- **Accessibility.** Visible focus ring on every control; colour is never the only signal
  (a block says "done" in words); `--muted`, the lightest text allowed, is at least 5:1 on white; anything a finger must hit is at least 44 px (`--hit`); `prefers-reduced-motion` is
  honoured; the toast is announced.

## First run

### Sign-in (`views/signin.js`)

Nothing is shown, and no sample data is loaded, until Cadence knows whose week it is.

1. **Start.** Two ways: an email, or just a name. The page says honestly what each
   means (an email follows you between the extension and the website; a name stays in
   this browser and can be upgraded later). A checkbox agrees to the terms and
   privacy policy.
2. **Email path.** Type an email → "Send code" → Cadence emails a code → type the code
   (6 to 10 digits, `signin-resend` after a minute) → choose a password (at least 8) →
   (first time) give a name.
3. **Returning.** Email and password; "Email me a code instead" (`signin-code-instead`).
4. **Conflict.** If this device and the account both have a plan, a screen asks which to
   keep, showing what is in each. Nothing is overwritten first.
5. A sign-in link in the address bar completes step 2 when it was asked for here.

Errors: wrong code or password ("That code did not work. Check it and try again"),
a project that cannot email that address yet, too many tries (waits, says when).

### Onboarding (`views/onboarding.js`)

1. **What do you do outside class?** Tap tiles for activities (practice, a team, a
   job...). Each opens a small sheet for days and times or a weekly target.
2. **Bring in your homework from Canvas.** "Connect Canvas" (`ob-canvas`) opens `setup.js`
   at its Canvas row. Once a link works, the screen says how many assignments came in and
   the bottom button changes from "Skip for now" to "Next". "Connect calendars"
   (`ob-calendars`) offers the others. Left out inside Canvas, or when Canvas is already
   connected; the calendars are then offered at the bottom of the first screen.
3. **When is school?** A sheet for school days and hours, and roughly when you sleep.
4. Done: Today opens, and the **tour** (`tour.js`) offers six one-sentence stops, a ring
   around each control. It shows once, can be skipped, and is replayed from Account >
   "Show me around".

## Today (`views/today.js`)

Purpose: the one thing to do now.

| Element | Behaviour |
| --- | --- |
| Date, greeting, one sentence ("1 block planned today, about 30m...") | Read-only. The sentence says how many blocks and minutes, or that the day is clear |
| Nudge card (a partner or leader) | "Mark as read" (`seen-nudge`) removes it |
| **Next block** card (tinted with the thing's colour) | Shows when, the title, course, minutes, "part 1 of 2", and one line of what to do. **Start block** (`start-session`) marks it started and runs a timer; **Log it as done** (`checkin-session`, on an activity block) records it without a timer; **Move it later** (`skip-session`) lets the plan place it again; **Open guide** opens the assignment's guide. While running the buttons become **Mark done** (finishes the block, or the check-in sheet for an activity) and **Stop timer** (`stop-session`); stopping or finishing records the real time |
| **Look over next week** (Sundays only) | Says how many assignments are due in the coming week and how much time is planned. **See next week** (`sunday-week`) opens it on the calendar; **Not today** (`prompt-dismiss`). Either puts it away until the next Sunday. Not shown when next week is empty. It takes the place of the suggested next step that day |
| Check-in prompt ("How was Robotics build nights?") | **Check in** opens the check-in sheet (feel: great, okay, tough, an optional note, minutes); **Skip today** (`skip-fixed`) |
| Day strip | The day as a path of blocks; tapping opens the day |
| Streak card and week dots | Counts days with at least one check-in or finished block; "N freeze ready" |
| Week in review | Opens last week's review |
| Coming up | Tomorrow and the next days with total time; tapping opens that day |
| Crew glimpse | Partners' latest, "Open crew" |

States: nothing planned ("A clear evening"), set-up prompts (connect Canvas, connect
calendars) as cards that can be put away (`prompt-dismiss`).

## Calendar (`views/calendar.js`, `week.js`)

Purpose: everything with a time.

- **Add to your calendar** box ("Dentist Thursday at 3") reads the sentence; "Add to
  calendar" creates an event, or opens a sheet if it needs a missing piece.
- Week or Day toggle (`cal-mode`); previous and next (`week-shift`) over four weeks;
  "Go to today" (`week-today`).
- The grid has an hour ruler and seven columns. **Four kinds of block, four colours**
  (school grey, events blue, activities green, planned work orange); the legend names
  exactly those four. Assignments appear twice on purpose: a "due" marker on the day
  they are due, and the blocks where the work happens.
- Tapping a block opens what it is: an event (edit or delete), an event found in email
  (its sender, subject and the exact words it came from, with **Delete** and Undo),
  an activity (check in), a work block (the assignment's guide).
- Side pane: the week's warning card (e.g. "No free time left for practice" with "Ask
  Cadence to move things"), and **The next seven days** with a bar per day.

## Activities (`views/activities.js`, `commitments.js`)

Purpose: the things nobody assigns.

- Check-in prompt at the top when one is due.
- **This week**: each activity with its schedule or target and a **ring** that fills as
  you check in ("2 of 5"). Tap the ring to open the activity.
- **Add an activity** opens the commitment sheet: kind, name, days and times (fixed) or
  a weekly target and length (flexible), organisation, position, and a description for
  applications.
- **Your record**: hours and descriptions, built from check-ins, with a copy button
  (`copy-record`) formatted for the Common Application's limits.
- **Last week in review**: what worked, with one suggestion to adopt (`apply-suggestion`)
  or put away.

## School (`views/plan.js`, `guide.js`)

Purpose: what there is to do and how big it is.

- **Add an assignment** box takes a sentence ("Spanish quiz Thursday, 30 min"); it reads
  course, title, due date and length, and asks only for what is missing.
- Groups, in the order to start: **Start today**, **This week**, **Later on**, **Catch up**
  (overdue). Rows have a date tab, the title, course, due date and the estimate; the
  checkbox marks done (with Undo).
- A row opens the **assignment**: what it is, the estimate and why (a rationale list),
  an estimate stepper ("a little longer"), pin, edit, and the guide.
- The **guide** (`views/guide.js`): what you are doing, what to submit, the steps tied
  to your blocks, and where the materials are (links open on the Canvas site only).
  **Add to Google Calendar** (`push-item-toggle`) appears here when connected.
- Side pane: **Start these first**.

## Crew (`views/crew.js`)

Purpose: people who notice when you show up. Needs an email account; otherwise it says
so and offers to sign in.

- **Accountability partners**: tiles with a ring and a streak; **Invite** (`invite-partner`)
  makes a link/code. A partner's page shows what they share and lets you cheer or nudge.
- **Clubs and classes**: cards with the goal ("Build nights, 2x a week"), a countdown to
  the big day, member count and a ring for the team. **Join** with a code, **Start one**
  (name, kind, goal, times a week, big day).
- A club page: the team ring; for **leaders**, post an update, nudge a member or everyone
  behind, new code, remove a member; for members, "Add to my plan" (adopt the goal) and
  Leave. Leaders hand the club over by leaving.
- The **feed**: partners' and clubs' check-ins, newest first, with kudos (`kudos`).
- Limits are said in plain words ("That is enough nudges to one person for today").

## The assistant (`views/agent.js`)

Purpose: say what is going on; the week is rebuilt, and shown.

- A message box (type, or the microphone `agent-mic`), suggestion chips, and a chat
  list (`agent-chats`, new chat `agent-new`, delete).
- Each reply: a sentence, a **list of exactly what changed** (the operations), **what
  moved** ("Essay: Wed, Thu"), and **Undo** (`agent-undo`) for the whole change. A reply
  that moved tonight's stop time says why. If a model could not answer, the reply says
  the sentence was read on the device.
- `/secret` opens outline mode: pick an assignment, get an outline of how to do it
  yourself.
- "What Cadence knows about you" (`agent-memory`) opens notes and preferences, each with
  what it changes, and each can be switched off or deleted.
- When closed on a wide screen the page uses the full width; when open it docks.

## Account (`views/account.js`)

Reached from the avatar. Sections: **Your days** (when school runs, roughly when you
sleep, and how you work: the only things Cadence cannot work out itself), **Connected**
(calendars: connect, last read, errors, how often to check, add Cadence's blocks to
Google Calendar; import a calendar file), **Preferences** (appearance, "Show me around",
the assistant, what Cadence knows about you, anonymous usage data with a switch
`usage-toggle`, **Download my data**) and **Account** (email, password, sign out,
**Delete account**, which asks, says what is removed and cannot be undone). Sign-out
warns if the latest changes are not saved yet.

## Command palette (`views/palette.js`)

`⌘K` or `/`. A box and a list: actions first (start the next block, ask, add an activity,
add an assignment, refresh, switch theme, shortcuts), then places, then activities and
assignments that match. `↑` `↓` move, `Enter` chooses, Escape or a click outside closes.
An empty query lists everything.

## What the interface must never do

- Show an error code or a stack trace.
- Move or remove something without saying so and offering Undo.
- Load sample data into a real account.
- Show events found in email to an AI company, or send them anywhere.
- Use a second accent colour, a gradient, a pill-shaped button, an emoji icon, an
  em dash, or motion that nobody asked for (`DESIGN.md` has the full list).

## Starting, signing in and leaving (December 2026)

Design: [ACCOUNTS](../design/ACCOUNTS.md). Code: `views/signin.js`, `views/manage.js`,
`savePrompt.js`.

| Screen | What is on it | What each control does |
| --- | --- | --- |
| Start (`/app`) | The mark, "Start planning your week", three stacked buttons, the words that Continue as Guest agrees to the terms and is for people 13 or older, a set-aside guest week if there is one, and Sam's planned week (beside the buttons from 1024px, below them on a phone) | **Create Account** (primary) and **Sign In** (outlined) open their screens; **Continue as Guest** (quiet) starts at once, offline too; **Go back to it** reopens a week set aside at sign-out |
| Create Account (`?start=create`) | Continue with Google (only when switched on), email, password with Show, the 13-or-older box, **Create Account** | Nothing is sent, and Google is not opened, until the box is ticked; the message sits next to the box. A guest's (or name-only) week comes along |
| Sign In (`?start=signin`) | Continue with Google, email, password, **Sign In**, "Forgot your password?", links to Create Account and Continue as Guest | Never shows the box. A wrong password says so and points at the link below |
| Forgot (`?start=forgot`) | Email, **Send a code** | Says the same whether or not the address has an account, then the code, then a new password |
| One more step | The box and **Create Account**; "Cancel and go back" | For a first Google sign-in that did not start at Create Account. Cancel deletes the empty account Google made |
| Which week | Keep both (primary), the account's, this browser's; Cancel | Nothing in this browser changes before the answer. The one not kept waits 30 days under Manage account |
| Account | **Sign Out** at the top, beside the name | A sheet says nothing is deleted, and for a guest that the week is set aside here. Its button is the ordinary primary colour, never red |
| Manage account | Signing in (email, password, Google), Your data (Download my data), and last, under a rule, a short "Delete account" paragraph with a small red text link | The link opens the deletion screen; nothing is deleted from here |
| Delete | First: what is deleted, what is not, a way to download first, **Keep my account** and **Continue to delete**. Then: "Type DELETE to confirm", the password (or an emailed code, or Google), **Keep my account** and **Permanently Delete My Account** | The last button is not a form submit, so Enter never presses it. Pressed with something missing, it says what, next to the field, and deletes nothing. Afterwards, a screen says what was deleted, with **Back to the start** |
| Save your progress | A small card in the bottom right corner (above the tab bar on a phone): "Want to save your progress?", **Create an Account**, **Maybe Later** | For a guest with an assignment or activity, once setup and the tour are done and no sheet is open. Maybe Later puts it away for a week, and the second time for good |
