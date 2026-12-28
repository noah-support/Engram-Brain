# 0010: One AI provider, behind a small interface

**Status:** accepted, 28 December 2026

## Context

Engram must be able to change its AI model. The first design used the Vercel AI SDK, which supports many providers.

## Decision

`packages/orchestrator/src/model.ts` is the only file that talks to a provider. It uses the official Anthropic SDK. The rest of the code only knows one function: a question with a fixed form goes in, and an answer in that form or “I do not know” comes out.

- New models refuse settings that older ones needed. A general library follows later, and then calls fail.
- There is one library less between the text of a company and its provider.
- A pretend model in the tests is a few lines.

The small model reads messages. The main model chooses between names and compares facts. Admins can change both in the settings. Every call is counted with its cost, and reading stops at the monthly limit.

A refusal by the model counts as “I do not know”. Engram does not send the same text to another model on its own.

## Price

A second provider needs an extra function in that one file.
