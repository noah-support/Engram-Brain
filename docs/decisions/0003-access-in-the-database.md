# 0003: Access is enforced in the database

**Status:** accepted, 27 December 2026

## Context

One forgotten check in the application could show someone a secret.

## Decision

Every read runs as a known person or agent, and row security in PostgreSQL filters the rows. The web server, the intake and the orchestrator each have their own database user with only the rights they need. The application never connects as the owner of the tables.

A reader needs access to the region **and** must belong to the audience of the source.

## Alternatives

Checks in application code only. Simpler and easier to test, but every new query is a chance for a leak.

## Price

Queries are harder to write and can be slower. Keyword ranking uses word statistics over all rows, also hidden ones. Mineness therefore never shows raw search scores, and the leak test covers this.
