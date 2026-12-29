# Connector sheet: HubSpot

- **Sheet status:** draft. Built in a later phase, so check it again then
- **Checked on:** 27 December 2026
- **Sources:** [webhooks](https://developers.hubspot.com/docs/api-reference/latest/webhooks/guide), [change sources](https://knowledge.hubspot.com/properties/hubspots-change-sources)

## What it reads

| Record type | Source rank | Lane | Author known? |
| --- | --- | --- | --- |
| Deal, company and contact fields | system | fast | From the change source |
| Note, email | message | batch | Yes |
| Any change made by an agent | unverified | fast | The agent |

## Parts that can be linked to regions

Record type, pipeline and single field.

## Fields

A proposal. The owner can change each level.

| Field in the app | Attribute | Level |
| --- | --- | --- |
| Deal stage | deal stage | state |
| Expected close date | expected close date | state |
| Deal owner | is handled by (relation) | full |
| Company of a deal | belongs to client (relation) | full |
| Role of a contact | role at client | full |
| Amount | amount | pointer |
| Phone, address, other fields | none | pointer |

## Rights and keys

Read rights only, for contacts, companies and deals. Notes and emails need their own rights.

## Receiving

- Events arrive in batches. HubSpot does not promise an order, so Mineness sorts by `occurredAt`.
- `eventId` is not guaranteed to be unique, so it cannot recognise a duplicate by itself. Mineness uses the object, the property and `occurredAt`.
- Every request is checked for its signature.

## Limits

HubSpot sends at most 10 requests at a time by default. It retries up to 10 times within 24 hours. A nightly comparison repairs what was still missed.

## Hard cases

- **Edits:** a new version for each changed field.
- **Deletions:** both the normal and the privacy deletion event remove the data. They can arrive in any order.
- **Merged records:** the event names the winner and the merged records. Mineness links the entities, so the merge can be undone.
- **Person, system or agent:** `changeSource` tells where a change came from. HubSpot lists custom agents and its customer agent as separate sources.

## Open questions

- What are the exact values of `changeSource` for agents? The documentation gives names for people, not the values in the event.
- Which signature version applies to the type of app a company creates?
