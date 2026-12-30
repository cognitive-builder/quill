# Quill for Microsoft Word

This is a local development add-in. Use a spare `.docx` and non-confidential test data. **Review open document** sends main-body text, revisions, Word comments and attribution to a **new** review on the Quill server. It does not replace the Word body. Once connected, supported edits sync in both directions.

The web Review Desk can edit document text in place, with Track Changes, Accept, and Reject on the current paragraph. The Word pane keeps Word as the editor for the open document. Deterministic pane tools work with `QUILL_AI_KEY` unset. First-walk clone steps are in [QUICKSTART.md](QUICKSTART.md).

## Run and sideload

1. On the computer running Word or its browser, use Node 22 and a current Microsoft 365 subscription supporting WordApi 1.6. Your organization must permit custom add-ins. Use a normal editable document, not Protected View or locked tracking.
2. From the project root, run `npm ci`, `npm run cert` (trust the local development certificate), then `npm run word`. Alternatively, set `QUILL_KEY` and `QUILL_CERT` to paths to a trusted localhost PEM key and certificate before starting the server. Keep the server running. Check `https://localhost:3000/word.html` in a browser: it should load without a certificate warning. The standalone browser tab is **not** the Office host.
3. Use the project's `public/manifest.xml` (also at `https://localhost:3000/manifest.xml`). It requests read/write document access. The add-in loads Microsoft's hosted Office.js and this machine's HTTPS task pane; `localhost` does not refer to a remote development VM.
   - **Word on the web:** Open a document in editing mode. From **Home → Add-ins → More Add-ins → My Add-ins**, choose **Upload My Add-in**, select the XML and upload. Allow access to localhost if the browser prompts. Menu labels vary by build.
   - **Windows desktop:** Place the XML in a shared folder. In **File → Options → Trust Center → Trust Center Settings → Trusted Add-in Catalogs**, add the folder's UNC path, enable **Show in Menu**, restart Word and install Quill from **Add-ins → More Add-ins → Shared Folder**.
   - **Mac desktop:** Quit Word, copy the XML into `~/Library/Containers/com.microsoft.Word/Data/Documents/wef/` (create `wef` if needed), restart Word and select Quill from the developer add-ins menu.
4. Select **Home → Open Quill**. Sign in if prompted. Owners and reviewers can connect; viewers cannot import or sync. Keep one task pane connected per review. Click the document title to open that review in a browser. Wait for **Synced with Word** before choosing **More → Disconnect Word** or switching documents.

See Microsoft's [sideloading instructions](https://learn.microsoft.com/office/dev/add-ins/testing/test-debug-office-add-ins) for host-specific options and restrictions.

## Choose a connection

- **Review open document** is the default. Each use creates a separate Quill review. One main-body paragraph maps to one clause. Word controls authorship and timestamps on insert.
- **More → Resume matching review** reconnects the currently displayed review without importing or writing. Select it first under **More → Documents**. Paragraph order, styles (title, heading, body), original/current text and shared threads must match. Thread matching must be unique. Word's paragraph IDs are session-local: after reopening, an exact match by position preserves Quill IDs but cannot prove file identity. Check both documents first.
- **More → Create copy in blank document** inserts the displayed review into an empty Normal paragraph in a new, blank document. Existing text (including whitespace), markup, comments, extra paragraphs and unsupported structures block creation. It never clears the body. This is a text copy, not a layout clone. Unapplied proposals stay in Quill.

## Select, comment and review

The Word pane uses the same 3-mode review scope as the web desk: **Review Entire Document**, **Review Tracked Changes**, or **Review Changes Since Version** against a prior saved round. Scope filtering is deterministic and still runs with AI off. If a returned copy changes text outside Word Track Changes, Quill shows a **Hidden/Untracked Redline Alert**.

On the web desk, **Upload returned Word draft** stores the counterparty’s DOCX as the next Word round-trip version, then runs Changes Since Version and hidden-redline analysis against the latest sent round. The counterparty stays in Microsoft Word. Quill does not watch an email inbox and does not send the file. **Mail and drive** can open a chosen Outlook, Gmail, SharePoint, or Google Drive PDF or DOCX into intake. The original file stays in the mailbox or drive.

Setup is a 30-second guide for Word Desktop, Word 365 Online, or the web desk if Word is unavailable. The pane includes a **Chat** tab with numbered citations and proactive unfilled-placeholder warnings, drag-and-drop TXT/DOCX context files, **Approve and add comment** (tracked edit plus a counterparty-safe Word comment), a **CURRENT** vs **PROPOSED** batch modal, and a live **Sync •** indicator with the web desk. Chat, placeholder warnings, and batch review work with AI off.

Highlight unique plain text in **one** untracked Word paragraph and press **Check selection**. Check the quote before running review. Use up to 250 UTF-16 code units, without control characters, caret or backslash. Repeated wording requires more context. Word's search result must equal the live selection. Changing the saved revision invalidates the quote. Focusing evidence selects just that exact match; stale or ambiguous evidence never selects a whole paragraph instead.

Only threads explicitly marked `audience: "word"` and their individually Word-marked replies can be sent to Word. Word readers can see them. Internal, private, unmarked and external-only notes are excluded, including from comparisons. Word imports are tagged `word`. New shared threads anchor to paragraph content. Native updates retain Quill-only conversation; deleting a native thread with private replies leaves an internal copy. Edit or remove existing native messages in Word. Mentions, rich comment markup and exact comment offsets are not transferred.

Use Word for tables, lists, fields, controls, rich formatting, images, headers, footnotes, paragraph breaks, structure and ambiguous edits. Unsupported writes pause instead of flattening a paragraph. Multiple revisions appear as a combined before/after with the native authors. Decide them in Word, except for a verified same-session replacement pair produced by the bridge. There is no blanket accept/reject. Plain Word edits become accepted text. Decision history is inferred from observed text, not an audit of intervening keystrokes.

## Recover safely

**Pending writes** means Word does not yet reflect saved Quill edits. The pane checks roughly 1.5 seconds after each cycle, compares both copies with the last verified snapshot and rereads Word after writes. Quill-only notes and proposals do not themselves trigger a Word write.

1. On **Sync paused**, choose **Compare & recover**. Save both copies. A failed Office batch can be partially applied; check the actual document, comments and Track Changes setting. The comparison reflects the last read, not a live preview.
2. **Merge independent edits** is offered for separate changes without structural or same-item conflicts. Approval rechecks the snapshots. Otherwise reconcile wording, decisions and shared threads manually in Word and the web review. Use **Retry sync** to reread and resume; a remaining conflict pauses again. Restore a removed paragraph with local notes if possible.
3. If they cannot be reconciled, **Disconnect** and use **Review open document** to keep the Word version as a separate review. The previous review and its private notes stay in Quill. Never retry creating a copy in a partially written file.

There is no atomic lock across Word and Quill. Avoid simultaneous edits and large documents. The bridge temporarily changes tracking for insertions and restores the previous mode in `finally`. Disconnect cannot cancel already submitted operations.

## Integration and verification

`src/word/word-pane.jsx` exports default `WordHeader` for `<WordHeader bridge={bridge} />` with a `useRef(null)`. It uses the desk's authenticated `send` and role. The bridge is `connectWord({getDoc, dispatch, onStatus, mode, canEdit})`, with `pull` (default), `resume` and `push`. `getDoc` must synchronously supply the latest review. `dispatch` returns the saved review or throws; it must preserve IDs and reject stale revisions. Pull sends `{type:"import", doc}`; later updates send `{type:"native", clauses, changes, comments, expectedRevision}`. `onStatus(message, details)` reports sync state and paused comparisons. The returned connection provides `stop()`, `pending()`, `retry()`, `merge()`, `focus(clauseId, evidence?)` and `captureSelection()`. Capture gives `{clauseId, start, end, quote, revision}` with an exclusive end; the header passes that same object to desk selection state and review settings.

Run `node --test tests/word.test.js` (Office API double) and `npm run check:word` (Office.js declarations). Neither runs Microsoft 365. For a live smoke test:

1. Pull a saved test file with comments and revisions. Verify the web link, original and current words, and a unique selection. Try duplicate wording and a table; neither should produce an unsafe edit.
2. Verify that creating a copy refuses an occupied file. In a new blank document create a copy, select **Review → All Markup**, apply a suggestion and check tracking restoration. Accept in Word; reject a separate single revision in Quill. Check the other copy after each.
3. Reply to a native thread; resolve and reopen it. Add one internal and one Word-visible comment. Verify only the shared conversation reaches Word, without duplication.
4. Exercise independent and overlapping edits between polls, then reconnect the exact pair. Verify recovery retains review IDs, local notes and history. Check that a viewer has no sync actions.
