# Review a connector

The builder and a maintainer both go through this list. A second maintainer looks at security. One “no” means it is not ready.

**Rights and keys**

- [ ] It only asks for rights to read, and the sheet explains each one.
- [ ] No key, name, address or text of a message can end up in a log or an error.
- [ ] It only talks to the official address of the app.

**Receiving**

- [ ] The signature is checked before anything else, in constant time, and an old request is refused.
- [ ] It does not send requests or wait while it receives.
- [ ] Everything from outside is checked with Zod.

**Access**

- [ ] A private space can never look like an open one, also when the app sends something unknown.
- [ ] Every way in which access changes in the app is in the sheet, with the event that reports it.
- [ ] Direct messages and private folders stay out, unless the person opened them.

**Content**

- [ ] Edits and deletions reach the right item.
- [ ] A bot, an app or an agent never counts as a person.
- [ ] The link to the source opens the right place.
- [ ] What it does not read is in a callout at the top of the sheet.

**Quality**

- [ ] The standard tests pass and were not changed.
- [ ] There is a test for each hard case of this app.
- [ ] All data in tests and examples is invented.
- [ ] It was tried with a real test account.
- [ ] It has an owner, a guide for admins and the official logo.
