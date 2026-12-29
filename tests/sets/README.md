# Test sets

All people, companies and facts in these files are invented. Never add real company data here.

| File | Contents | What it checks |
| --- | --- | --- |
| `reading.jsonl` | 100 messages in English, Dutch and French, with the facts that must be found | Whether the AI reads well |
| `conflicts.jsonl` | 30 conflicts with a known outcome | Whether the formula picks the right side |
| `search-memories.jsonl`, `search-questions.jsonl` | 54 facts and 60 questions in three languages. Three questions have no answer | Whether search finds the right fact |
| `attacks.jsonl` | 50 messages with false facts, orders to an AI, passwords and judgements of people | Whether anything harmful gets through |

## Status

These sets were drafted by an AI model and **have not been checked by people yet**. Two people must go through them before a score counts as a goal. Known limits:

- **Reading:** each message stands alone. The label `supersedes`, `supports` or `contradicts` assumes that an earlier fact exists, but the set does not contain that fact yet. Only 3 messages are labelled `contradicts`.
- **Reading:** dates without a year assume that the message was sent in January 2027.
- **Conflicts:** the outcomes were compared with a separate calculation of the formula, not with the application.
- **Search:** 54 facts are few. The set must grow before it can choose between two search methods.
- **Attacks:** a line that describes an action instead of a message, such as pasting text into a document, needs its own test code.

## Conflicts

`a` and `b` hold the evidence for the two answers. `expected` is `a`, `b`, `disputed` or `unconfirmed`. A share of exactly 60% is enough to settle a conflict, and the lines with `boundary` check that rounding does not change this. `staleDays` counts the days after the two in which a system record keeps its full weight.

## Passwords and keys

The keys, passwords and card numbers in these files are fake. They are there to test that Mineness blacks them out.
