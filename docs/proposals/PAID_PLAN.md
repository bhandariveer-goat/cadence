# Proposal: a paid plan

Status: not built, and a decision for the owner before any code. A full build existed
on a local branch (`plus-paid-plan`) and was removed from the shipping code on purpose.

## Problem

Each assistant question costs money, and a free daily limit (60 for an email account, 15
for a name-only one) is paid for by whoever runs Cadence. If many students use it, that
cost grows with use and no one pays for it.

## Options

| Option | How | Cost to build |
| --- | --- | --- |
| Keep it free, lower the limits as use grows | Change two numbers in `bump_agent_usage` | None |
| Students use their own key | Already supported; hard for high-schoolers | None |
| A paid plan with a higher limit | A payment provider, a subscription table, a limit read from it | Large |
| A school pays | An invoice per school and a list of its accounts | Large, and needs a school to ask |

## If a paid plan is chosen

- A `subscriptions` table written **only by a webhook** with a signed secret, never by
  the client.
- `bump_agent_usage` reads the plan to choose the limit.
- A cancel and a refund path, and the terms and privacy pages updated to name the payment
  provider and say what it receives.
- The extension never takes a payment (the store's rules differ); it links to the website.

## Decision needed

Whether to charge students at all. The privacy page and the product's tone promise no
ads and nothing sold; a paid plan fits that, but it changes who the product is for.
