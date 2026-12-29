# 0010: Admins choose the AI models

**Status:** accepted, 28 December 2026

## Context

Companies have contracts with different AI providers, and some may not send any text outside. Good models also change every few months.

## Decision

An admin chooses a provider and a model for each kind of work: reading messages, choosing between names, and comparing facts. It can be Anthropic, OpenAI, OpenRouter, xAI, Groq, a server of the company itself, or any other provider with an API like the one of OpenAI.

`packages/orchestrator/src/model.ts` is the only file that talks to a provider. It uses the Vercel AI SDK, which knows the differences between them.

- A new provider, address or model needs a second admin, unless a [super admin](0013-a-super-admin.md) does it. That person sees where the text will go.
- Before a model is saved, Mineness asks it one small invented question. A model that cannot answer in a fixed form is refused.
- Requests never follow to another address. OpenAI and xAI are told not to keep them.
- OpenRouter passes text on to other companies. Mineness only allows companies that do not keep the text and that can answer in a fixed form. Some models are then not available.
- Disconnecting a provider needs no second admin, because it only stops text from going out.
- A refused trial shows what the provider says, because that question is invented. Errors about real messages only show a number.
- A refusal, a cut-off answer or an answer in the wrong form counts as “I do not know”. Mineness never sends the text to another provider on its own.
- Every fact keeps the name of the models that read it.

An earlier version of this phase used the library of Anthropic only. That was replaced before release.

## Price

- Mineness knows the price of few models. For all others the admin fills it in, because the monthly limit depends on it.
- The quality differs for each model. Measure a new one with `tests/evaluate.ts` before relying on it.
- There can be one server of the company and one other provider at a time.
