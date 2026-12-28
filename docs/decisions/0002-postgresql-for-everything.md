# 0002: PostgreSQL for knowledge, access, search and queue

**Status:** accepted, 27 December 2026

## Context

A fact, its access rights and its place in the queue must always match. That is hardest when they live in different systems.

## Decision

PostgreSQL 18 holds everything except raw files, which go to S3-compatible storage. DBOS runs the background work and keeps its queue in PostgreSQL too. Search starts with keywords (BM25). Search by meaning is added only if it scores better on our test set.

## Alternatives

A separate search engine, message broker or graph database. Each adds a backup, an access model and a way to get out of step.

## Price

Search may need its own system at a very large size. Changing the database later means converting all data.
