# 0005: One install command, setup in the browser

**Status:** accepted, 27 December 2026

## Context

Installing must be easy for a small company and acceptable for a strict IT department.

## Decision

One command checks the server, creates the keys, starts the containers and prints a link with a one-time code. All other questions are asked in the browser. Docker is the only requirement.

The same release is also offered as a signed download with a checksum, and as a plain Docker Compose file.

## Alternatives

A command through npm. It would need Node.js on the server and a reserved package name.

## Price

Many IT departments refuse to run a script straight from the internet. That is why the other two ways must keep working as well, and be tested.
