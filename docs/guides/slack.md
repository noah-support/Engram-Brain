# Connect Slack

> [!WARNING]
> Engram is in development. Use a Slack workspace for testing, with invented messages. The text of messages in linked channels goes to Anthropic, the provider of the AI model.

> [!IMPORTANT]
> Engram does not read direct messages, group messages or files in Slack.

You need two Engram admins, an owner for each region, a Slack admin and an Anthropic API key.

## 1. Make Engram reachable for Slack

Slack sends messages to `https://your-address/hooks/slack`, so Engram needs a public address with HTTPS. An installation at `http://localhost:8080` cannot receive anything. For a test you can put a tunnel in front of it. Install Engram with the address of that tunnel as `ENGRAM_URL`.

## 2. Make the app in Slack

1. Open **Sources** in Engram, choose **Connect an app** and copy the settings.
2. Open [api.slack.com/apps](https://api.slack.com/apps). Choose **Create New App**, then **From a manifest**, and paste the settings.
3. Choose **Install to Workspace**.
4. Turn on **Delayed Events** under **Event Subscriptions**. Slack then tries again for 24 hours when Engram is down.
5. Copy the **Bot User OAuth Token** and the **Signing Secret** to Engram, and save.

A second admin approves the connection under **People and access**, **Requests**.

## 3. Add the AI key

Make a key with a spending limit in the [Claude Console](https://platform.claude.com). A system admin adds it under **Sources**, **AI model**. A second admin approves it. Until then, messages wait.

Engram has a monthly limit of its own: $100 at the start, in the setting `ai.monthly_limit_usd`. At that amount it stops reading, and messages wait until the next month.

## 4. Link channels

1. Add the app to each channel, with `/invite @Engram`. Tell the people in a private channel that Engram will read along.
2. Open Slack under **Sources**. Choose a channel and a region. The owner of the region has to agree.
3. Engram reads the last 90 days, and every new message within about 15 minutes.

| Channel | Who sees the facts |
| --- | --- |
| Public | Everyone who may read the region |
| Private | Only members of the channel who may also read the region |

Facts are under **Facts**. Each one shows its quotes, with a link to the message in Slack.

## What happens when

| In Slack | In Engram |
| --- | --- |
| Someone edits a message | Facts from the old text disappear, and the new text is read |
| Someone deletes a message | Its text and facts are deleted |
| Someone leaves a private channel | They lose access within minutes, at most within an hour |
| Someone posts a password, key or card number | It is blacked out before anything is saved, and the owner of the region gets a message |
| Slack cannot be reached for two days | Nobody sees the facts from Slack until it can be reached again |

Blacking out finds common kinds of keys, card numbers, and passwords that are named as such. It cannot find every secret.
