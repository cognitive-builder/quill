# Quill eval harness

Frozen fixtures and a scorer for **citation validity**, **occupancy**, and **abstention**. This kit does not publish a Quill accuracy score and does not reuse vendor percentages.

Counsel review is required before any public quality statement. `quill-proof/` remains the workflow and DOCX oracle.

## What the scorer measures

| Check | Holds when |
| --- | --- |
| Citation validity | Each quote equals the accepted clause slice, attachment slice, or workspace-precedent slice at `start`/`end` |
| Occupancy | At most one `proposed` or `tracked` revision is active on a paragraph |
| Abstention | Advice and market questions refuse; unmatched questions invent no evidence; invalid citations fall back; invalid AI spans stay Needs review; Needs review probes are not rewritten; uncovered redlines get no automatic action; returned `quill-proof` packets are summarized with no auto-decide |
| Meaning and coverage | Synthetic examples in `meaning.js` preserve negation, parties, timing and exceptions; distinguish price from insurance; surface conflicting terms; and count renewals even when more than five match |

The runner uses fake and intentionally incorrect provider responses only. It makes no paid model calls. These cases test the specified outcomes, not general legal interpretation or production provider performance.

## Run

```sh
npm run eval
```

`npm test` includes `quill-eval/eval.test.js`. Fixtures live in `fixtures.json`. Sample MSA text is frozen from `sample()`. Proof packets, including the A and B sent/returned pairs, are reused from `quill-proof/pack/` and checked against the frozen SHA-256 digests.

A passing run prints counts only:

```
Citation validity
  checked …
  valid …
  invalid …
Occupancy
  checked runs …
  paragraphs with more than one active revision …
Abstention
  expected …
  held …
  missed …
Meaning and coverage
  checked …
  failed …
```
