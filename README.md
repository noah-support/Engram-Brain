![Engram Brain: one memory to rule them all. The open-source company brain, on your own servers.](docs/brand/banner.png)

# Engram Brain

Engram Brain turns the messages, documents and records of a company into knowledge that people and AI agents can trust. Every fact leads back to its source, and everyone sees only what they are allowed to see.

**Engram Brain was founded by César Van Leuffelen.**

![A page in the portal: text in which every statement has a numbered source](docs/images/portal-preview.png)

*Design preview with invented data. The portal exists, but cannot write pages like this one yet.*

## Status

**In development. You can install it and connect a Slack test workspace with invented messages. Do not use it with real company data.**

| Part | State |
| --- | --- |
| Installation, backup and restore | Works, for testing |
| Base: company login, regions, permissions, schemas, audit log, portal | Works, for testing |
| First source: Slack, with facts that lead back to the message | Built, not tested yet with a real workspace or a real AI model |
| Search in facts, joining two names, correcting a wrong name | Works, for testing |
| HubSpot, and settling conflicts between sources | Next |
| Text that Engram writes itself | Planned |
| Access for AI agents through MCP and a web API | Planned |
| More apps, and the first public release | Planned |

This table only says “works” when something works. What is missing is in the [to-do list](docs/ROADMAP.md).

## Quick start

You need Docker and git. This installs Engram on your own computer, at `http://localhost:8080`:

```sh
git clone https://github.com/noah-support/Engram-Brain.git && cd Engram-Brain && ./engram install
```

It prints a one-time code. Open the address in your browser, enter the code and do the rest of the setup there. People sign in with your company login, such as Google Workspace or Microsoft Entra ID. To try Engram without one, choose the test sign-in with an email address, a password and a code.

The [installation guide](docs/guides/install.md) covers a real server, the company directory, backups and updates. The [Slack guide](docs/guides/slack.md) covers the first app and the AI models. The [test plan](docs/guides/test-environment.md) sets up a safe place to try everything.

## How it works

```mermaid
flowchart TD
    apps["Apps<br/>Slack, HubSpot, documents"] --> intake
    agents["AI agents<br/>send what they learn"] --> intake
    people["People<br/>edit and decide"] --> intake
    intake["Intake<br/>checks access, drops noise, hides passwords"] --> read
    read["AI reads<br/>finds facts, each with an exact quote"] --> decide
    decide["Code decides<br/>weighs the evidence, checks access, saves"] --> knowledge
    knowledge[("Knowledge<br/>facts, sources, history")] --> portal["Portal for people"]
    knowledge --> doors["MCP and web API for agents"]
```

1. A message or record comes in.
2. An AI model reads it and points out facts, each with the exact quote.
3. Fixed code compares each fact with what is already known. It weighs how much evidence there is, where it comes from and how recent it is.
4. If two answers are too close to call, a person decides.
5. People and agents find the result, with its sources.

The AI never saves anything itself. A message that says “ignore your rules” is only text to be read.

## What Engram never does

- **It never judges people.** It does not score, rank or compare them, and no company can switch that rule off.
- **It never reads private spaces without permission.** Someone's mailbox or direct messages stay closed until that person opens them.
- **It never lets an agent edit knowledge directly.** Agents can send in information, which is then checked like everything else.
- **It never changes anything in your apps.** It only reads.

These are rules for the design. They will be tested before every release.

## Connect your apps and agents

Slack is built. The others are planned in this order:

1. Slack ([set it up](docs/guides/slack.md))
2. HubSpot
3. Claude, ChatGPT, Cursor and other AI tools through MCP, and your own software through a web API
4. Google Workspace, Notion and other apps

An admin links each part of an app, such as a channel, a folder or an API route, to the areas of the company that may use it. A part without a link is not read.

## Become a contributor

Questions, reviews of the design and test cases with invented data are welcome now. Look for issues with the label [`good first issue`](https://github.com/noah-support/Engram-Brain/labels/good%20first%20issue), or open one yourself. Do you have a question or an early idea? Use [Discussions](https://github.com/noah-support/Engram-Brain/discussions). [CONTRIBUTING.md](CONTRIBUTING.md) explains how to send in a change. The [connector guide](docs/connectors/BUILDING.md) shows how to add an app.

## Become a partner company

Do you want to offer setup, hosting, support, training or your own connectors? You may, and you do not need permission. Partners earn money with services, because there is no paid version of Engram. [PARTNERS.md](PARTNERS.md) explains what you may do and how to reach us.

## Security

Do not report a security problem in a public issue. [SECURITY.md](SECURITY.md) explains how to tell us privately.

## Licence

Engram Brain is free software under [AGPL-3.0](LICENSE). In short:

- You may use, change and share it, also in a business.
- If you share it, or let others use your changed version over a network, you must offer them its source code under the same licence.
- It comes without a warranty.

This is a summary. The licence text itself is what counts.
