# 0007: Large tables are split on their ID

**Status:** accepted, 27 December 2026. Replaces the last line of the table in [0006](0006-data-model-additions.md).

## Context

Stimuli, percepts, events and the audit log are split by month, so that an old month can be cleaned up quickly. PostgreSQL requires the column on which a table is split in every unique key. Splitting on a date would put that date in every reference to these tables, and the same message could come in twice with a different date.

## Decision

These tables are split on their ID. An ID is a UUID of version 7, which starts with the time at which it was made. So the ID alone says in which month a row belongs.

A small separate table, `senses.stimulus_key`, holds the app, the ID in that app and the version. It makes sure that the same version of the same item comes in only once, also across months.

## Price

- An ID must always be made by the database or by code that makes the same kind.
- The month is when the row was made, not when the message was written.
- One extra table to write to for every message.
