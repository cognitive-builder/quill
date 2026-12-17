---
cursor:
  subagentId: "bc-2baede07-bf63-5a2c-8923-5bc7edfbee1d"
---

# Contract review proof kit · synthetic v1

**Facilitator package.** Copy this directory intact as an offline test resource, outside the product bundle and any public web root. No installation, app, account, network or library dependency. Run commands from here with Python 3.9+ (`py -3` on Windows). Use fresh copies; keep evidence outside the kit. Never send these files.

**Evidence boundary:** inputs, answer key and positive/negative controls are constructed examples. No counsel validation, human benchmark, Gavel or Quill outcome, native Word verification, OOXML schema certification or customer data is included.

## Start

```sh
python3 audit.py selftest
python3 score.py blank
```

The first command checks all 15 DOCX digests, content structure, round deltas and challenge controls. The second emits only a CSV header. To reproduce the files separately, `python3 fixtures.py rebuilt` creates a **new** directory; compare its `sha256.txt` with `pack/sha256.txt`. The checker uses only ZIP/XML bytes and the fixed references, never the generator or a product reader.

Read `protocol.md` before allocating trials. Keep `key.md`, scripts, controls and unused packets hidden. Hand out **one** neutral sheet and only its assigned input(s) from **one** of `pack/A/` or `pack/B/`:

| Sheet | Input | Facilitator |
|---|---|---|
| `blind/first.md` | `first.docx` | First-pass decision |
| `blind/word.md` | `order.docx` | Capture initial, tracked and rejected files |
| `blind/handoff.md` | `schedule.docx` | Stage six proposals, one revision and two audiences per key **before** timing |
| `blind/return.md` | `sent.docx`, `returned.docx` | Last outbound round, not the original draft |
| `blind/conflict.md` | `first.docx` | Separate session and copy; use scripted divergence |

`pack/controls/probes.docx` holds nine isolated rule cases in paragraph order. Use the key for expected outcomes. For the product-only bench, run each paragraph separately as well as the complete file. Do not expose these probes as practice trials.

## Check real output files locally

Save the exact bytes before reopening or normalizing. Freeze intended names in advance. The following commands run on supplied controls; replace the path with a real test output and set the assigned packet and expected author(s) for a trial.

```sh
python3 audit.py inspect pack/B/returned.docx
python3 audit.py order pack/A/order.docx --set A
python3 audit.py external pack/controls/A-external.docx --set A --editor Reviewer
python3 audit.py external pack/controls/A-leak.docx --set A
python3 audit.py external pack/controls/A-overbroad.docx --set A
```

The final two **must exit nonzero**: the first hides a split private marker outside the main document, the second adds an unauthorized proposal and private comment. `inspect` reports contents without an expected-state comparison. Use `external`, `tracked-only`, `clean`, `accepted` for the staged schedule; `order`, `selected`, `rejected` for the Word test. `--commenter` overrides the expected editor name for the public comment. `--forbid TEXT` adds a search phrase; repeat as needed.

JSON lists SHA-256 by part, paragraph text with all changes rejected/accepted, structural locations, exact insertions/deletions and authors, comment anchors/text/authors and tracking flag. Locations are one-based block/table/row/cell/paragraph positions; offsets are zero-based Unicode code points within each projected paragraph. Scan hits identify part and marker number: 1–2 private codes, 3–8 full proposed sentences in key order, 9+ added phrases. Treat reports as restricted evidence: they contain extracted content.

**Exit 0 means only that the modeled checks found no discrepancy.** Nonzero means mismatch, manual review or unreadable input; do not clear on an error. Strict comparison can flag harmless split runs, reordered changes, richer markup, extra trailing paragraphs or host rewrites. Keep the original discrepancy and adjudicate independently. The parser covers these small transitional WordprocessingML fixtures, not arbitrary or hostile files, complete rendering, encrypted/encoded payloads, formatting or all modern comment forms. It is not a sanitizer.

For every output compare **prediction → preview → actual package → reopened copy**. Check all ZIP parts independently, including document properties, relationships, comments/replies, deleted/hidden text, headers/footers, custom XML, embedded content and unexpected parts. Verify no excluded proposal or private explanation appears even without its marker. Reopen a copy in actual Word with All Markup, Original and final views; check authors, spans, geometry, track settings, comments and repair warnings. Record any discrepancies. A clean scan cannot substitute for this step.
