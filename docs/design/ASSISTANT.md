# Design: the assistant

How a sentence like "I'm tired, an hour tonight" changes the week. Code:
`src/lib/agent.js` (offline reader), `agentllm.js` (with a model), `agentops.js`
(the operations), `agentspec.js` (instructions and tools), `gemini.js`, `groq.js`,
`providers.js`, `netlify/functions/agent.mjs` (server), `src/panel/views/agent.js`
(the panel).

## Goal

The student says what is going on. Cadence changes the plan, **shows exactly what
changed and what moved because of it, and can put everything back with one tap.**
The assistant must work with no AI at all, must never see events found in email,
and must never change anything the student did not ask for.

## Everything is an operation

Whatever reads the sentence, a change is expressed as plain data in a small set of
operations (`agentops.js`): add an event, add an activity, add an assignment, put a
number on one day, change school or sleep, mark something done or move it, remove
it. Each operation is checked by `clock.js` (real times, real dates, weekdays 0 to
6, sensible numbers) and **applied to a copy of the plan**. The result is shown as
a diff: what was added, and which blocks moved where. Nothing touches the real plan
until it is applied, and `agent-undo` restores the whole previous plan.

## Two readers, one set of operations

1. **Offline reader** (`agent.js`): rules that read the sentence on the device. It
   always works and is the fallback when a model call fails. It handles running
   late, "X until time", lengths ("30 min"), "remember that ...", and more.
2. **A model** (`agentllm.js`): the model gets the message and a summary of the week
   and calls tools (`agentspec.js`) that map one to one onto the operations. The
   tool results are fed back so it can see what its changes did, until it replies.

Which model answers:

| Student has | Path |
| --- | --- |
| Their own Anthropic key | The browser calls Claude directly (`directTransport`) |
| An account, or only a name | The browser calls `/api/agent`; the server uses the company named by `assistant` in `src/config.js` (Groq, Gemini or Claude) |

The server (`agent.mjs`) checks the student's sign-in, counts the question in the
database (`bump_agent_usage`), calls the model with one deadline for the whole
request, and gives the question back (`refund_agent_usage`) when the student got
nothing usable. See [DATABASE](DATABASE.md) for the counting.

## Hidden events: the privacy rule

Events found in email stay on the device and are never shown to any model.

- `forAssistant(state)` builds the copy the model works on: email events removed,
  schedule recomputed. The model plans on that copy only.
- When the model is done, its changes are **replayed on the real plan**
  (`replay`), and `checkOnRealPlan` re-checks the real plan:
  - if tonight's stop time would leave schoolwork undone because an email event
    took the evening, the stop time is moved later by the same rule and the student
    is told in a sentence;
  - if an event the model added overlaps an email event, the student is told, by
    time only.
- Those sentences are for the student. They are never added to the conversation
  sent back to the model, and `scripts/claims_check.py` fails if that ever changes.

## Conversation hygiene

- Chats are kept in this browser only (`chats.js`); a chat can hold a copy of the
  week, so it is never synced.
- A long chat is restarted rather than trimmed; so is a chat that moved between
  models, because each keeps parts the other cannot read.
- Empty model turns are dropped before they are sent back, or every later request
  in that chat would be refused.
- `/secret` opens outline mode (`outline.js`): how to do an assignment yourself,
  never the work itself.

## Limits and failure

Browser calls to a model time out (`fetchJsonWithin`). The server has a budget for
the whole request and ends cleanly if a provider is slow. A student over the day's
limit is told so and the offline reader answers. A reply cut off mid-thought is
thrown away, and is not charged.

## Intended versus actual

| Intent | Today |
| --- | --- |
| The assistant never suggests a time that clashes with something it cannot see | It cannot see email events, so it can; the student is told afterwards |
| Understands any phrasing | The offline reader handles common phrasings; a model handles the rest, when one is available |
| Reading email on request | Turned off (`emailToAssistant: false`) because it would send email to an AI company |

## Tests

`scripts/assistant_test.js`: the checks on what a model sends, the second look at
the real plan, and the email-event rules. `scripts/server_test.js`: the server with
the network stubbed (limits, refunds, deadlines, providers).
