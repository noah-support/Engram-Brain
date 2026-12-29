# 0008: The queue is a table of our own

**Status:** accepted, 28 December 2026. Fills in the queue of [0002](0002-postgresql-for-everything.md).

## Context

Every message that comes in is read later, by background work. The first design used the library DBOS for this. It remembers each step of a piece of work, so that it can continue after a crash.

## Decision

The queue is the table `senses.job`. The worker takes a row with `for update skip locked`, reads the message, and saves the result.

- The message and its place in the queue are saved in one transaction. Neither can exist without the other.
- DBOS would store the outcome of each step, and so the text of messages, in tables of its own. Those tables have no row security, and deleting a message in Slack would not delete that copy.
- One item takes a few seconds. After a crash it is read again from the start. Saving checks whether the item is still waiting, so nothing is saved twice.

## Why not Redis

A queue in Redis is faster, but speed is not the limit here. One message takes seconds of AI time. In the load test the table took in 150 messages a second.

- Saving a message in PostgreSQL and adding it to Redis are two steps. After a crash between them, a message is never read, or the queue points to a message that does not exist.
- A second service needs its own backup, password, updates and monitoring at every company that installs Mineness.
- The queue holds no text, only the ID of a message.

Redis becomes sensible when the queue slows down the database, or when many servers do background work. All code that takes work from the queue is in `packages/orchestrator/src/worker.ts` and a few database functions, so it can be replaced.

## Price

- We maintain the retries, the limit for each connection and the rest after failures ourselves, in about 80 lines.
- A crash in the middle of an item costs a second call to the AI model.
- Work with many long steps, such as writing a whole schema later on, may need more. That gets its own record.
