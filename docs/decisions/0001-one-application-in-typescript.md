# 0001: One application, in TypeScript

**Status:** accepted, 27 December 2026

## Context

Companies must be able to install Mineness easily, and outsiders should be able to build connectors. Most waiting time comes from AI models and the database.

## Decision

One application with six modules: hippocampus, association cortex, senses, barrier, recall and brainstem. The same code runs as web server or as worker. A module only changes its own tables, and a build check enforces that. Everything is written in TypeScript.

## Alternatives

- **Rust:** less memory and stricter, but slower to build and harder for contributors.
- **C++:** memory errors are a security risk in a system that reads untrusted text.
- **Separate services:** harder to install and to keep consistent.

## Price

More memory use, and weak performance for heavy calculations. If a load test shows that one part is too slow, only that part moves to a faster language.
