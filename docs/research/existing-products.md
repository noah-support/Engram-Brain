# Existing products

Checked on 27 December 2026, from the public repositories and README files. We did not install or test these products.

The question was whether something already combines four things: self-hosted, a fixed formula that settles conflicts, human edits that always win, and a source for every fact.

| Product | Licence | Close to Mineness | Difference |
| --- | --- | --- | --- |
| [Onyx](https://github.com/onyx-dot-app/onyx) | MIT, with separate enterprise folders | Self-hosted, many connectors, takes over permissions, MCP server | Searches documents. Its README describes no settled facts |
| [GBrain](https://github.com/garrytan/gbrain) | MIT | Self-hosted, permissions per page, handles corrections | Built on Markdown pages for agents |
| [Supermemory](https://github.com/supermemoryai/supermemory) | MIT | Extracts facts, handles contradictions and expiry | Resolves contradictions automatically. Its README names no fixed formula and no person who decides |
| [Graphiti](https://github.com/getzep/graphiti) | Apache-2.0 | Every fact has a source and a period | A library. Its README leaves access control to whoever builds on it |

**Conclusion.** We found no product whose README describes all four. That is not proof that none exists.

## Reuse

| Part | Decision |
| --- | --- |
| Ideas for periods and sources (Graphiti) | Same principle, own implementation on PostgreSQL |
| Connectors from Onyx | Useful as an example of how permissions are read. Python, so not reused directly |
| [Nango](https://github.com/NangoHQ/nango) for connectors | Not used. The Elastic License 2.0 is not an open-source licence |
| Official Slack library (`@slack/web-api`, MIT) | Used |
