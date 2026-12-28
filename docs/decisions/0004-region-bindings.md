# 0004: Parts of external systems are linked to regions

**Status:** accepted, 27 December 2026

## Context

Readers need access to a region, but a fact that is not in a schema yet has no region of its own. Companies also want to decide which part of an older system belongs to which area.

## Decision

A connector lists its parts: channel, folder, API route, record type or field. An admin links each part to one or more regions, and the owner of every region involved approves it.

- The most specific link wins.
- A part without a link is not read.
- Someone may read a fact if they have access to one of its regions and belong to the audience of the source.
- Evidence from a narrower set of regions never ends up in a memory that more people can read.

## Alternatives

- **Audience only:** simpler, but everything loose is then outside the control of region owners.
- **One region per connection:** too coarse for systems such as an ERP.

## Price

More work when connecting an app. When a link changes, the facts behind it must be checked again.
