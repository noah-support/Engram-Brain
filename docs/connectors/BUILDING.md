# Build a connector

**Version 1.** A connector says in `guideVersion` which version of this guide it follows.

This is the fixed way to add an app to Mineness, for people and for AI agents. The complete example is Slack: its [sheet](slack.md) and its [code](../../connectors/slack/src/index.ts).

A connector only translates. It turns what an app sends into items that look the same for every app. It does not save, decide what is true, or decide who may see something. It may only import `@mineness/connector-kit` and `zod`.

## The twelve steps

### 1. Check

Search the [issues](https://github.com/noah-support/Mineness/issues) for the app, and open one if there is none. Check that the app has an official API, that its terms allow this use, and that an app can get rights to read only. Stop when one of these is missing.

### 2. Describe

Fill in the [blank sheet](SHEET-TEMPLATE.md) and save it as `docs/connectors/<name>.md`. Use only the official documentation, with links. A maintainer approves the sheet before you write code. What the connector leaves out goes in a callout at the top.

### 3. Copy the template

```sh
pnpm new-connector <name>
```

This makes `connectors/<name>`, which already passes the standard tests with an app that does not exist. If there is no sheet yet, it also makes a blank one.

### 4. Sign in

Describe the keys in `secret`. Ask for the fewest rights, and only for reading. If the app can be set up from a file with settings, return it from `manifest`. Keys never go in code, logs or errors.

### 5. Receive

`receive` first calls `checkSignature`, before it looks at the content. It then returns a list of changes and does nothing else: no requests, no waiting. If the app cannot send changes, leave `receive` refusing everything and let `history` do the work.

### 6. Translate

Make an `Item` of each message or record:

| Field | Rule |
| --- | --- |
| `externalRef` | The same for every version of the item, and unique within the connection |
| `version` | A later version sorts after an earlier one, as text |
| `space` | The part that an admin links to a region |
| `isPrivate` | Fill this in whenever the app says it |
| `contextRef` | What must be read together, such as a thread |
| `changedBy` | `person` only when you are sure that a person did it |
| `path` | The part of the link after the address of the company |

Something without knowledge is `noise` with a reason. Check everything that comes in with Zod.

### 7. Match fields

For records with fields, the sheet says which field belongs to which attribute, and how much Mineness keeps. Amounts and personal details stay in the app. Choose the source rank in `recordTypes`: `system` only for a system that is the official place for that information.

> [!NOTE]
> Fields that go straight to an attribute, without AI, follow with the HubSpot connector. Until then, only text is read.

### 8. Hard cases

Go through every line under “Hard cases” in the sheet: edits, deletions, private spaces, changes in access, renamed fields, catching up after an outage, and telling a person from a bot or an agent.

### 9. Test

Fill `src/examples.ts` with invented data in the exact form of the app. The standard tests in `tests/connectors/standard.test.ts` find your connector by themselves:

```sh
pnpm vitest run tests/connectors
```

Do not change the standard tests to make a connector pass. Put tests for hard cases of this app in `tests/connectors/<name>.test.ts`. Then try it with a real test account.

### 10. Document

Bring the sheet up to date with what you built. Write `docs/guides/<name>.md` for the admin who connects the app.

### 11. Review

Go through the [checklist](REVIEW.md) yourself, then open a pull request. A maintainer goes through the same list, and a second maintainer looks at security.

### 12. Release and maintain

Name an owner in the sheet. Add the connector to `connectors` in `apps/server/src/parts.ts` and to the dependencies of `apps/server/package.json`. It needs the official logo, used as the app allows. Every company starts with the connector switched off. The owner checks the API of the app for changes twice a year.
