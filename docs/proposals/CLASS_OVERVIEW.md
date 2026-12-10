# Proposal: a teacher's view of a class

Status: not built. Related: [DATABASE](../design/DATABASE.md), [UI_SPEC](../ui/UI_SPEC.md#crew-viewscrewjs).

## Problem

A teacher who runs a class in Crew can see who is behind this week and nudge them. They
cannot see how the class is doing over time, or which weeks are hardest, so they cannot
plan around it.

## Design

A **Class** page for leaders of a class (`kind = 'class'`), showing only what students
already chose to share with the class:

- A row per week for the last eight: the share of members who hit the goal, as a bar.
- The members behind this week (already shown), sorted by how long since their last check-in.
- No individual hours, notes or feelings: only whether the weekly goal was met.

Database: one function, `class_history(target_club, weeks)`, `security definer`, answering
only for the club's leader, returning counts per week. It reads `checkins` for the club's
members **made for that club**, so nothing a student did not share is included.

## What it must not do

Show a teacher a student's schoolwork, estimates, or checks of other activities. The
function takes only a club and returns numbers per week.

## What it touches

`supabase/schema.sql` (one function and its grant), `src/lib/sync.js`
(`classHistory`), `src/panel/views/crew.js` (the page), the privacy page (what a teacher
can see), and tests.

## Open questions

- Should members see that the teacher can see this? Yes: a line in the club page.
