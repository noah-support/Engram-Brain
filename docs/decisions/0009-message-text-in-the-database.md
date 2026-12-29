# 0009: The text of messages is in the database

**Status:** accepted, 28 December 2026

## Context

The first design kept the content of each message in file storage, with only a reference in the database.

## Decision

Text is in the table `senses.content`. The web server cannot read it, not even for an admin. Only the function that receives items can write it, and only the functions for the AI steps can read it.

- When someone deletes a message, the text and everything that Mineness learned from it disappear in the same transaction.
- One backup holds everything. Restoring to a moment cannot leave text and facts that do not match.
- Installing needs one service less.

Text that taught Mineness nothing is deleted after 30 days. File storage follows with the first connector that reads files.

## Price

The database grows faster. A text is at most 100,000 characters, and the rest is cut off.
