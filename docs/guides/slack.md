# Connect Slack

> [!WARNING]
> Mineness is in development. Use a Slack workspace for testing, with invented messages. The text of messages in linked channels goes to the AI provider that you choose, unless the model runs on your own server.

> [!IMPORTANT]
> Mineness does not read direct messages, group messages or files in Slack.

You need an Mineness super admin, or two admins. You also need an owner for each region, a Slack admin and an API key of an AI provider or a model on your own server. For a first try, follow the [test plan](test-environment.md).

## 1. Make Mineness reachable for Slack

Slack sends messages to `https://your-address/hooks/slack`, so Mineness needs a public address with HTTPS. An installation at `http://localhost:8080` cannot receive anything. For a test you can put a tunnel in front of it, as the [test plan](test-environment.md) shows.

## 2. Make the app in Slack

1. Open **Sources** in Mineness, choose **Connect an app** and copy the settings.
2. Open [api.slack.com/apps](https://api.slack.com/apps). Choose **Create New App**, then **From a manifest**, and paste the settings.
3. Choose **Install to Workspace**.
4. Turn on **Delayed Events** under **Event Subscriptions**. Slack then tries again for 24 hours when Mineness is down.
5. Copy the **Bot User OAuth Token** and the **Signing Secret** to Mineness, and save.

For a super admin the connection works at once. Otherwise a second admin approves it under **People and access**, **Requests**. The same goes for the AI models and channels below.

## 3. Choose the AI models

Under **Sources**, **AI models**, a system admin connects a provider: Anthropic, OpenAI, OpenRouter, xAI, Groq, your own server, or another provider with an API like the one of OpenAI. Use a key with a spending limit.

At the start, all work goes to Anthropic. To change that, choose a provider and model for each of the three kinds of work. Mineness tries the model first. Until all three have a connected provider, messages wait.

A model on the same machine as Mineness has the address `http://host.docker.internal:<port>/v1`.

Mineness has a monthly limit of its own: $100 at the start, in the setting `ai.monthly_limit_usd`. At that amount it stops reading, and messages wait until the next month.

## 4. Link channels

1. Add the app to each channel, with `/invite @Mineness`. Tell the people in a private channel that Mineness will read along.
2. Open Slack under **Sources**. Choose a channel and a region. The owner of the region has to agree, unless you are a super admin.
3. Mineness reads the last 90 days, and every new message within about 15 minutes.

| Channel | Who sees the facts |
| --- | --- |
| Public | Everyone who may read the region |
| Private | Only members of the channel who may also read the region |

Facts are under **Facts**. Each one shows its quotes, with a link to the message in Slack.

## What happens when

| In Slack | In Mineness |
| --- | --- |
| Someone edits a message | Facts from the old text disappear, and the new text is read |
| Someone deletes a message | Its text and facts are deleted |
| Someone leaves a private channel | They lose access within minutes, at most within an hour |
| Someone posts a password, key or card number | It is blacked out before anything is saved, and the owner of the region gets a message |
| Slack cannot be reached for two days | Nobody sees the facts from Slack until it can be reached again |

Blacking out finds common kinds of keys, card numbers, and passwords that are named as such. It cannot find every secret.
