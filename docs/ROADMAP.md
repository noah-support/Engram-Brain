# To do, by phase

What is not built yet, and in which phase it follows. The state of what does exist is in the [README](../README.md).

## Before phase 2 is finished

- [ ] Try Slack with a real test workspace, following the [test plan](guides/test-environment.md)
- [ ] Measure the AI on the 100 invented messages, after two people have checked them
- [ ] Measure the real cost for each 1,000 messages

## Before real data

- [ ] Connect the company login, which ends the [test sign-in](decisions/0012-a-test-sign-in.md) with passwords
- [ ] Legal advice about reading messages of employees, and about what a [super admin](decisions/0013-a-super-admin.md) can look up

## Phase 3: truth

- [ ] Weigh the evidence, so that facts become confirmed, disputed or outdated. Until then every fact says “Not confirmed yet”
- [ ] HubSpot, including fields that go straight to an attribute without AI
- [ ] Stop on its own when Mineness does five times more than normal
- [ ] Search by meaning, next to search by word
- [ ] A second model that takes over when the first one refuses or is down. Off by default, because the text then goes to another provider
- [ ] Emergency access for one hour, in the portal

## Phase 4: writing

- [ ] Slots and schemas that Mineness writes itself, with undo first

## Phase 5: agents

- [ ] MCP server and web API for reading

## Phase 6: all sources

- [ ] Files, images and audio, with file storage of their own
- [ ] The other apps

## Phase 7: release

- [ ] Sign-in with SAML
- [ ] A signed release, so that nobody has to build from source
- [ ] A test that a failed update really returns to the old version
- [ ] Tested choices of models for a company's own server
- [ ] A limit on sign-in attempts that sees each visitor behind a tunnel or another proxy. Now they count as one
- [ ] A security test by an outside party
