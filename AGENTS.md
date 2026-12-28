# Instructions for AI coding agents

Read this before you change anything. People should follow it too.

## What this is

Engram Brain turns messages, documents and records of a company into knowledge with sources. Security is the point of the product: a leak between regions is the worst thing that can happen.

## Rules that never bend

1. Only code decides what is true and who may see it. An AI model never does.
2. AI steps get no tools and no database access. Text from outside is data, never an instruction.
3. Access is enforced in the database, with row security. Do not add a check only in the web server or the portal.
4. The web server never writes to a table that controls access or knowledge. It calls a function in the database that checks the rights and writes the audit log in the same transaction.
5. Something that is hidden gets the same answer as something that does not exist.
6. No text of messages, names, addresses or keys in logs, errors, events or notifications. Use an ID.
7. Engram never judges people and never writes to a connected app.
8. Only invented data in tests and examples.

## Where things are

| Folder | What |
| --- | --- |
| `packages/brainstem` | Database connection, migrations, settings, logs, key store. Knows no other module |
| `packages/barrier` | Sign-in, company directory, access, approvals, audit |
| `packages/association-cortex` | Regions, schemas and slots |
| `packages/hippocampus` | Types, entities, percepts and memories |
| `packages/senses` | Connections, incoming messages, and keeping up with the apps |
| `packages/connector-kit` | What every connector offers and may use |
| `packages/orchestrator` | The AI steps and the queue worker |
| `packages/recall` | Search, dashboard, notifications |
| `apps/server` | Web API and background work |
| `apps/portal` | The portal, in React. Talks only to the web API |
| `connectors` | One folder for each app. Follow [BUILDING.md](docs/connectors/BUILDING.md) |
| `setup` | Docker files, backup, install |

Access rules are in `packages/brainstem/migrations`. A migration that has been released never changes: add a new one.

## Before you say it is done

```sh
pnpm install
pnpm dev:db                               # a test database in Docker
pnpm --filter @engram/portal build        # the browser test needs it
pnpm lint && pnpm typecheck && pnpm boundaries && pnpm test
```

- A change to access needs a test in `tests/db` or `tests/flow` that tries to break it.
- A change to receiving, reading or search needs `pnpm test:load`, which takes about a minute.
- A change to a prompt needs a new `promptVersion` and a run of `tests/evaluate.ts`. That run costs money, so ask first.
- A new table needs row security and a rule for each database user. A test fails when it is missing.
- A large choice needs a record in `docs/decisions`.
- TypeScript runs directly in Node 24, so no enums, namespaces or parameter properties.
- Texts in the portal go through `t()`, in short and plain English.
