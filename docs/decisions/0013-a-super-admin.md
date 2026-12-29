# 0013: The first person is a super admin

**Status:** accepted, 28 December 2026. Replaces the rule that risky actions always need two people.

## Context

Every risky action needed a second admin, also in a company with one admin. Someone who was named as owner had to accept that, which looked like approving yourself. In the first test, people got stuck and could not see what they were waiting for.

## Decision

- The first person is the super admin. A super admin does everything alone, and can name others. There is always at least one.
- Other admins still need a second person for risky actions: a new admin, an app, an AI provider or model, and access to a region that they do not own.
- Someone else always decides who owns a region: the present owner, the super admin, or another admin. The new owner no longer accepts, but gets a message. Only a super admin can name themselves.
- An admin names someone else as owner of an empty region alone, because nothing can leak yet.
- The owner and the stand-in are two different people. A stand-in cannot replace the owner.
- Whoever waits sees who can approve it. Whoever has to decide gets a message in the portal, and by mail when there is a mail server. The mail does not say what it is about.

A super admin does not read everything automatically. They first give themselves access to a region. Facts from a private channel stay with the members of that channel.

## Price

- One stolen or misused account of a super admin opens every region. Everything done without a second person is in the audit log as `alone.`, and the log cannot be changed. But nobody is asked first.
- A super admin can look up what one person read, for one day, with a reason that stays in the log. Employees see this in their account. Check it with your works council or lawyer before using real data.
- When the last super admin leaves, whoever runs the server names a new one with `./mineness super-admin`.
