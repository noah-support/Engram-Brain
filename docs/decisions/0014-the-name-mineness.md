# 0014: The project is called Mineness

**Status:** accepted, 29 December 2026.

## Context

The project was called Engram Brain. Mineness is a term from the philosophy of mind: the sense that an experience or a memory is yours. That is what the project is about: what a company knows belongs to that company.

There is no release yet, but there are test installations. They have database users, settings, folders and backups with the old name.

## Decision

- Everything that people see is called Mineness: the portal, messages, documents, the logo, the packages (`@mineness/...`) and the command (`./mineness`).
- `./engram` stays as a second name for the command, so that an existing installation can update.
- Names inside an installation stay as they are: the `ENGRAM_` settings, the `engram_` database users, the database, the folders in the containers, the backup name and the names that keys are derived from. Changing those would break an existing installation or make its keys and backups unreadable.

## Price

Someone who runs or develops Mineness still meets the old name in settings and in the database.
