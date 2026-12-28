# 0006: Additions to the data model

**Status:** accepted, 27 December 2026

## Context

While preparing the build, some requirements turned out to have no place in the first complete data model.

## Decision

| Addition | Why |
| --- | --- |
| Author of a stimulus, separate from the sender | Several messages from one person may count only once |
| Status “waiting” for a percept, with the reason | “Unsure” is a valid answer, and is tried again later |
| Fixed type for admin roles | The rights of an admin are not tied to a region |
| Table for portal sessions | People can see where they are signed in, and sign out elsewhere |
| Table for notifications | People choose what they want to be told, and how |
| Table for AI calls | Cost and quality per step, model and region |
| Hash of the previous line in the audit log | A removed or changed line is noticed |
| Table for region bindings | See [0004](0004-region-bindings.md) |
| Original date in the unique key of a stimulus | PostgreSQL requires the partition column in that key |

## Price

More tables to maintain. Each later addition gets its own record.
