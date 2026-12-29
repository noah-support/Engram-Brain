# 0011: Private spaces need a link of their own

**Status:** accepted, 28 December 2026. Adds to [0004](0004-region-bindings.md).

## Context

An admin can link a whole app to a region. A private channel that is added to the app later would then be read without anybody deciding so.

## Decision

- A link to the whole app, or to a kind of record, never covers a private space. Each private space needs its own link.
- When a message says that its channel is private and Mineness does not know that yet, the message is not saved. Mineness first asks the app who the members are.
- When a link is removed, everything that came only from that part is deleted.
- When the app has not answered for two days, everybody loses access to what came from it, until it answers again.

## Price

Linking many private channels is more work. An app that is down for two days makes knowledge disappear from view, although nothing is lost.
