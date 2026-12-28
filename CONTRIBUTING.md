# Contributing

Thank you for helping. Engram Brain is in an early stage, so the most useful contributions right now are questions, reviews of the design and small, focused changes.

## What is welcome

- Bug reports with steps to reproduce them.
- Improvements to the documentation, especially where something was unclear to you.
- Test cases: a message or record, and what should be learned from it. Use invented data only.
- Connectors for other apps. Follow the [connector guide](docs/connectors/BUILDING.md).

Ask questions and share early ideas in [Discussions](https://github.com/noah-support/Engram-Brain/discussions). Use an [issue](https://github.com/noah-support/Engram-Brain/issues/new/choose) for a bug or a clear proposal. There is a form for each kind.

Please open an issue before you start on something large. That way nobody builds the same thing twice, and you know beforehand whether it fits.

## Never include real company data

Do not put real messages, names of clients, keys or passwords in an issue, a test or a pull request. Everything in this repository is public.

## Set up the code

You need Node 24, pnpm 8 and Docker.

```sh
pnpm install
pnpm dev:db                           # a test database in Docker
pnpm --filter @engram/portal build    # the browser test needs it
pnpm lint && pnpm typecheck && pnpm boundaries && pnpm test
```

`./tests/install.sh` makes a real installation in Docker, restores a backup and removes everything again. It takes a few minutes.

[AGENTS.md](AGENTS.md) shows where everything is and which rules never bend. The large choices are in [docs/decisions](docs/decisions/README.md).

## Send in a change

1. Fork the repository and create a branch.
2. Keep the change small and about one thing.
3. Add or update tests when behaviour changes.
4. Explain in the pull request what changes and why.

A maintainer reviews every pull request. Changes to access control, security or the way facts are decided get a second review.

## Rules that no change may break

- Only code decides what is true and who may see it. An AI model never does.
- AI steps have no tools and no access to the database.
- Every fact keeps its source.
- Engram never judges people.
- Engram never writes to a connected app.

## Licence of your contribution

By contributing, you agree that your work is published under the licence of this repository, [AGPL-3.0](LICENSE).
