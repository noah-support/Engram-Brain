# Connector sheet: Slack

- **Sheet status:** approved on 27 December 2026
- **Checked on:** 27 December 2026
- **Sources:** [Events API](https://docs.slack.dev/apis/events-api), [verifying requests](https://docs.slack.dev/authentication/verifying-requests-from-slack), [message event](https://docs.slack.dev/reference/events/message), [conversations.history](https://docs.slack.dev/reference/methods/conversations.history)

> [!IMPORTANT]
> **The first version does not read direct messages or files.**
> It reads only messages in channels that an admin linked to a region and to which the app was added. Direct messages, group messages, images, documents and audio in Slack are skipped, and Engram does not store them. Direct messages follow later, and only for people who opt in themselves.

Each company creates its own internal app. Engram supplies the app manifest.

## What it reads

| Record type | Source rank | Lane | Author known? |
| --- | --- | --- | --- |
| Message by a person | message | batch | Yes |
| Message by a bot or app | unverified, or dropped as noise | batch | The app |
| Message by someone from another company (shared channel) | message for a known contact, otherwise unverified | batch | Yes |

Reactions, join messages and messages without content are dropped. Files are not read in the first version.

## Parts that can be linked to regions

The channel. A new channel stays off until someone links it.

## Fields

None. All text goes through the AI steps.

## Rights and keys

| Right | Why |
| --- | --- |
| `channels:read`, `groups:read` | List channels and see who is a member |
| `channels:history`, `groups:history` | Read messages in channels the app was added to |
| `users:read`, `users:read.email` | Match an author to a person in the company directory |

The app gets no right to write. Direct messages need separate rights and stay out until opt-in per person is built.

## Receiving

- Slack sends events to one address. Engram stores the event and answers within 3 seconds, as Slack requires. All other work happens later.
- The signature is an HMAC with SHA-256 over the version, the timestamp and the raw body. Engram compares it in constant time and refuses requests older than 5 minutes.
- An item is recognised by channel and message `ts`. The version is the `edited.ts`, or the `ts` itself for a new message.

## Limits

- Slack sends at most 30,000 events per hour per workspace. After that comes an `app_rate_limited` event, and Engram reads the missed period from the history.
- `conversations.history` allows 50 or more requests per minute for internal apps. Slack advises at most 200 messages per request. On a refusal, Engram waits as long as `Retry-After` says.
- Slack can switch events off when more than 95% of deliveries fail within an hour.

## Hard cases

- **Edits:** `message_changed` gives a new version. Facts from the old version are withdrawn.
- **Deletions:** `message_deleted` withdraws the facts and deletes the stored text.
- **Private channels:** only read when the app was added and the channel is linked. The audience is the list of members.
- **Changes in access:** member events and a full comparison every hour. When it cannot be checked, access stays closed.
- **Outage:** Slack retries three times, after which Engram reads the history from the last item it has. *Delayed Events* adds hourly retries for 24 hours and should be on.
- **Person, system or agent:** a message with a `bot_id` was not written by a person.

## Open questions

- Which events does Slack send when a public channel becomes private? Test this in a real workspace.
- A thread reply can arrive long after its parent. Test how far back the context must go.
