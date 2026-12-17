# Quill 2 — Contract Redlining Demo

## Start the browser demo

Extract the entire ZIP into a writable folder. In that folder, with Node.js 22 or newer installed, run:

```sh
node server.js
```

Open **http://localhost:4173** and keep that terminal running. The prebuilt web app works without npm installation, network access, Office, API keys, or a subscription. Do not open the HTML files directly. To use a different HTTP port, set `PORT` before starting. Use only one server process per data folder.

### A short walkthrough

1. **Inspect.** The fictitious Master Services Agreement opens as Alex Morgan, reviewing for the client. The sample has six proposed redlines, one already tracked confidentiality edit, and two comments. Select a paragraph or an outline entry; click a card to jump back. Red strikethrough means delete, green underline means insert. The toolbar switches among all suggestions, tracked markup, the clean draft and accepted text.
2. **Try both seats.** Choose **Share → Open as Maya Chen**. Keep the new tab open beside the first. This is a second browser reviewer, not a simulated Word session. Both tabs use the same local server. The Share link is local to this machine; the names are labels, not authenticated identities.
3. **Verify and decide.** Open **Rule & evidence → Show source** on the payment suggestion. Check the original words, source version, rule and rationale. **Track edit** creates a tracked change. Try Undo and track again. In Maya’s tab choose **Changes → Extend payment terms → Accept**. Check Alex’s text. Track another proposal and reject it from the opposite side. Dismiss skips an untracked proposal; Reject discards a tracked change. **Track filtered edits** acts on eligible proposals in the active priority filter. Approval requests, unresolved conflicts, uncertain findings and native-only edits cannot be bulk applied. Changes → Decision history distinguishes outcomes. Undo requires the same saved revision.
4. **Collaborate.** Comment on a paragraph or suggestion. Internal is the default. Choose Counterparty only for a thread eligible for deliberate export, or Word for a thread visible to Word readers. Replies inherit visibility. Resolve and reopen threads. Double-click a paragraph or select **Suggest edit** for custom wording, or use a proposal’s pen. There is one active revision per paragraph. To test contention, have both reviewers open the same proposal, make different edits, save one, then choose **Keep both proposals** on the other. An owner compares the two versions and chooses; the alternative remains in history. If the base paragraph changed, copy your draft before reopening. This is not an offline editing queue.
5. **Change the review.** Use **Settings**, or highlight text inside one paragraph and choose **Check selection**. Confirm Client or Provider and verify names, select a stance, governing-law preference and scope. Try `Net 45` or `applicable fees => agreed charges`. A TXT/DOCX context file can supply these formats. Check recognized and ignored lines. **Policy, rules & approvals** allows single-rule review, enabling/disabling rules, preferred and fallback wording for the matched phrase, escalation guidance and approval routing. Routed edits wait for an owner. A run refreshes in-scope unedited playbook proposals, preserving manual edits, approvals awaiting action and tracked changes. **Rules** includes passes, uncertainty and stale results. Check each source version; a selection or single-rule rerun leaves unrelated findings from previous settings intact. Resolve pending changes and rerun affected rules.
6. **Compare and export.** Compare saved versions with the draft, a proposal preview or another DOCX. The initial snapshot is the accepted base; later snapshots include tracked text, not proposals. **Export → Counterparty** defaults to a tracked-only redline with zero comments. Explicitly select allowed threads, then review the inspected text, authors, spans, exclusions and outstanding decisions. **Clean** takes tracked wording; **Accepted text only** omits it. Both omit proposals and comments. **Internal** can explicitly include untracked proposals and internal threads. Do not forward internal copies. Word-only threads are not exported. Files are downloaded locally; nothing is emailed.
7. **Open a file.** The folder menu lists local reviews, creates a **Fresh sample** without overwriting earlier work, or imports DOCX. Try `examples/original.docx` and `examples/marked-up.docx`. An imported review opens settings; already tracked paragraphs must be decided before another proposal is added. On narrow screens use the top-right panel icon to open the review.
8. **Review a return.** Choose **Save as sent round** in Export or **Returned drafts → Mark as sent**. Give the version a name. Upload their returned DOCX against the last sent round, or **Try demo return** for an explicitly simulated return. Inspect untracked amounts, deadlines, defined terms and deletions; follow the Before and Returned links, including neighboring text where a clause is missing. Accept the returned text, track a counter against it or escalate for owner review. These decisions update the live review. Paragraph alignment is approximate; verify your source before deciding.
9. **Reuse policies and read the brief.** Name matters from the document menu. Owners save a policy under Settings; reuse its name for a new version. Open a fresh review and select the saved version. Shared settings include instructions, not source attachments, names or selection. The source matter holds the policy, so deleting it removes its versions from the library. **Brief** shows accepted text only. Ask “When are invoices due?”, try a Client-side summary, or inspect Missing terms. Follow citations to check each excerpt. Deterministic matching cannot prove absence or answer general legal questions.

Keyboard: Alt + ↑/↓ traverses issues, Alt + H jumps to high priority and Alt + E edits. Tab to actions and use Enter. Drag a divider or focus it and use arrow keys. Double-click to reset. Browser or Office shortcuts can take precedence.

### Real Word add-in

See **[WORD.md](WORD.md)** for Windows, Mac and Word on the web, supported APIs, safe connection choices, manual verification and limitations. Use a current Microsoft 365 Word host supporting WordApi 1.6. The project includes the genuine Office.js task pane, icons, and **[manifest.xml](manifest.xml)**. Stop the browser-only process before starting Word mode; the latter serves both HTTP and HTTPS using the same backend. On the machine with Word:

```sh
npm ci
npm run cert
npm run word
```

The certificate command installs a trusted localhost development certificate; alternatively supply trusted PEM paths as described in WORD.md. Sideload the manifest and select **Home → Open Quill**. **Review open document** imports without replacing the draft. Under More, create a copy only in a blank document or resume an exact match. Keep one connected task pane open; wait for sync before editing the opposite side. A paused sync offers comparison, explicit merge of compatible edits and retry. Reconcile overlapping edits manually, preserving both copies. Word mode needs Microsoft’s Office.js CDN. A browser displaying `/word.html` is not Word.

### What this demo does and does not do

- The local rules engine is deterministic, not generative AI, a substantive legal assessment or a live market benchmark. It recognizes a limited set of English MSA patterns and the instruction formats above. Unmatched rules need human review; a pass concerns only the specific pattern. The jurisdiction choice changes the governing-law clause, not a compliance analysis.
- The server binds to IPv4 loopback only. **Local demo** stores plain JSON under `quill-demo-v2/` without authentication. For an isolated **protected workspace**, run `node server.js --init alex "Alex Morgan"` once, back up the key separately, then `node server.js --protected`. See **[ACCESS.md](ACCESS.md)** for roles, identity, activity, retention, encryption and protected Word mode. All workspace members can read all matters and internal notes. This local prototype is not a reviewed production security boundary. Use synthetic data only.
- Server-sent events notify each client to fetch the latest revision. A conflicting write is refused; refresh and review the other changes before retrying. The first snapshot and up to 49 recent versions are kept (fewer for large files). This is not real-time character coauthoring.
- DOCX import extracts main-body text, common headings/numbering, paragraph-level text revisions and comments. Export rebuilds a new DOCX; it is not a layout-preserving copy. Detected complex content such as tables and independent revisions routes to the original Word file instead of allowing an unsafe export. Formatting, numbering, fields, media, anchors and non-body content may not transfer faithfully. Verify in Word before sharing. Use small unencrypted files (20 MB compressed limit, 3,000 paragraphs, 100,000 characters per paragraph, additional XML and review size limits).

### Source, tests and verification

`app.jsx`, `panel.jsx`, `dialogs.jsx`, `ui.jsx` and `style.css` implement the UI. `review.js` contains the sample and playbooks. `server.js` and `state.js` implement persistence, conflict checking and sync. `word.js` and `docx.js` implement live Office and file interchange respectively. `dist/` includes compiled assets, local fonts and third-party notices. `npm start` rebuilds the client and starts HTTP; `npm run build` rebuilds the client only.

```sh
npm ci
npm test
npm run check:word
npm run proof
npx playwright install chromium
npm start
# In another terminal, with the server still running:
npm run e2e
```

`npm run e2e` creates fresh local test reviews. `CHROME` may specify an existing Chrome executable instead of installing Chromium. `QUILL_URL` overrides the starting URL. In Word mode, `WORD_CHECK=1` includes a separate HTTPS pane check with the Office.js CDN **outside Word**. Browser automation ignores certificate errors only for this test pane.

`npm run proof` requires Python 3.9+ (`PYTHON` overrides the executable). It reads the intact **offline-only** `quill-proof/` facilitator kit, runs the independent controls, nine isolated and combined rule probes, both first-pass and returned drafts and the scoped numeral check. It stages six proposals, one track, an internal note and an external question per packet. It writes fresh actual DOCX outputs and audit records to a new temporary folder, calls the independent `audit.py` on all four recipient modes per packet, then reopens each in Quill. The server only serves `dist/` and its review APIs; the kit is never hosted. Keep the key and control materials separate from participants. See `quill-proof/README.md`, `protocol.md` and `key.md`.

Verified on Linux: two browser sessions, scoped rules, conflict and role guards, returned rounds, DOCX package checks, compact panes, Microsoft Office.js loading and shared HTTPS/HTTP state. The unchanged development manifest passed Microsoft’s validator. Office tests use an API double, not a running copy of Word. The table fixture is routed to Word, not reconstructed. No Windows/macOS/Word web, assistive-technology user study, human counsel scoring or head-to-head comparison was performed. No claim of superiority follows from the synthetic checks.
