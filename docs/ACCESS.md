# Quill · local workspace access

Clone https://github.com/cognitive-builder/quill, then run commands in the Quill folder with Node.js 22 or newer after `npm ci`. Keep a single server process per data folder. Leave `QUILL_AI_KEY` unset for the local demo. See [QUICKSTART.md](QUICKSTART.md) for the first walk and [PostgreSQL setup and migration](POSTGRES.md) for the database-backed mode.

## Choose a mode

- **Local demo:** `node server.js` opens a sample with no sign-in. Display names (including `?as=` links) are labels, not identities. Reviews are plain JSON under `quill-demo-v2/`. Use fictional data only. Cited AI stays off until an owner configures a provider.
- **Protected workspace:** stop the demo, choose a login and display name, and initialize once:

  ```sh
  node server.js --init alex "Alex Morgan"
  ```

  Enter a unique passphrase of 12–256 characters at the hidden prompts. Initialization creates the first owner and prints the path to a new encryption key. **Back up the key separately from the data.** Initialization exits without opening a port. For automation, supply one passphrase line on standard input, not the command line.

  Start the protected workspace each time with:

  ```sh
  node server.js --protected
  ```

  Open **http://localhost:4173/** and sign in. A workspace link alone never grants a seat. An expiring guest link can open a scoped guest view without creating an account. The data folder defaults to `quill-protected-v2/`. Starting without `--protected` opens the separate demo, not these files. No demo or v1 data is migrated.

## Accounts, privacy and activity

Use **Workspace access** in the document menu or select the role badge. Under **People**, enter a unique username, a display name, passphrase and role. Different accounts may share a display name. Check the `@username` when assigning work. Give credentials directly to the account holder. Do not put them in links. Owners can change or disable other accounts; this ends those sessions. There is no recovery service, passphrase reset or identity provider. Preserve the owner credentials; a second trusted owner can create replacement accounts.

| Role     | Access                                                                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Viewer   | Read accessible matters, internal threads, versions, shared playbooks, and matrices that include the viewer. No document writes. |
| Reviewer | Also review, edit and decide document changes, sync Word, import, create samples, manage rounds, create matrices, and act on assigned work. |
| Owner    | Also approve escalated edits, assign work, save playbooks, set private or shared access, rename matters, and manage accounts, retention, activity, matter grants, cited AI, and workspace policy toggles. |

Workspace seats stay Viewer, Reviewer, and Owner. Each matter can also name **Reviewer**, **Approver**, **Signatory**, and **Recipient** collaborators. Those labels describe the work on that matter. They do not create a workspace account.

The matter or workspace owner can prepare an expiring guest link for an approved summary, a file upload, or a sign-off. Quill does not send that link. A guest view shows the approved summary only. It never shows internal comments or playbook rationale. In a protected workspace a guest link still cannot grant a full seat: `/api/doc` and the rest of the workspace stay closed until someone signs in. Restricted matters retire outstanding guest links, the same way they retire email approval links.

Everyone is internal to this workspace. Matter restrictions, private playbooks, and private matrices hide records from other accounts. Internal notes are not meant for a counterparty copy. Read access does not prevent copying. Imported files and Word can supply their own revision or comment labels; these are not verified identities. Live workspace actions and presence use the signed-in account.

**Playbooks.** Starter templates stay shared. A saved playbook is shared with the workspace unless an owner marks it private. A private playbook is visible to its saving account, recorded by username, and to workspace owners. Display names are not identities. A matter that already applied a playbook keeps that snapshot for review. Changing visibility does not invent an author for an older record that has no username.

**Matrices.** A matrix is workspace-wide, private to its creator and owners, or shared with named accounts. Sharing lists only accounts that exist in this workspace. A matrix that includes a restricted matter stays hidden from anyone who cannot open every member.

**Internal exports.** Internal DOCX copies, playbook JSON and DOCX, matrix CSV and XLSX, portfolio CSV, and provenance JSON, PDF, and Markdown include the privilege header: “PRIVILEGED AND CONFIDENTIAL — Attorney-client communication and attorney work product. Internal use only. Do not forward.” Counterparty redlines do not. The header is a label on the file, not a legal determination.

In **Administration**, an owner can restrict a matter to owners and selected accounts. Restrictions do not grant editing rights. Existing and newly created matters start shared; the starter sample always remains shared. Restricting a matter retires outstanding email approval links and requires signed-in decisions. Re-sharing does not revive the old links. When a project, family or matrix spans restricted contracts, a user missing access to any member cannot view the mixed record. Workspace-wide memory, runtime, provenance, webhook and MCP views are unavailable to accounts with a partial view. Already displayed or exported material cannot be recalled.

For a separate trust boundary, set `QUILL_DATA` to a different empty folder before initialization and use that setting on every start. Use distinct keys, accounts and, if running simultaneously, different `PORT` values. These are local workspaces, not a hosted or network collaboration service.

**Activity** shows the latest 1,000 events, newest first, including sign-ins, document/version reads, changes, access administration, cited-AI toggles, AI assist, project reads, workspace-precedent reads, and deletion. It records usernames, timestamps, action summaries and applicable review IDs, not document text, Brief questions, provider keys, or passwords. It is a local operational log, not an immutable or comprehensive compliance record. Client-side exports are not observed. In file mode document and activity writes are separate. PostgreSQL commits them together.

The **AI usage log** is metadata only: actor, action, review id, provider label, and prompt version. Separately, Ask Quill saves questions, answers and citations per protected account. The demo shares conversation history. Deleting a review clears conversations that depend on that review.

The **governed provenance log** is a SHA-256 hash-chained record of first-pass review, verified spans, human acceptance or override, and approval decisions. Anyone who can open a matter can read that matter's `Provenance · N governed actions` log and export it as JSON or PDF. Workspace-wide provenance remains unavailable to accounts with a partial view. The log stores playbook version, model label, and verified quotes. It does not store provider keys, approval tokens, or passwords.

## Assigning protected work

- A new matter belongs to its creator. In **Approvals → Matter decisions**, a workspace owner can change the matter owner and assign each required approval role to an eligible owner or reviewer with access. Unassigned approvals block signature and activation. A vendor inferred from text can trigger review, but a directory vendor and business unit must be confirmed for metadata verification.
- The matter owner or a workspace owner can manage the lifecycle, save routing and extract obligations. Editing a document still invalidates decisions that no longer apply. Only the assigned account can approve, request revisions or resolve a request. A protected email token also requires that account’s sign-in. Restricted matters do not accept email tokens at all. The unprotected demo alone supports a token without a session. Quill does not send mail.
- New obligations inherit the matter owner. Later changes to the matter owner do not transfer existing obligations. Use **Obligations → Manage** to reassign one. Only the assignee can complete, reopen, set the invoice date or change the note. In-app reminders and **My priorities** use the same identity as **My Work → Assigned to me**; the workspace brief and **All work** cover all visible contracts.
- Legacy labels are never converted into accounts by name. Review older matters, save current routes and assign open work. Replacing an approver supersedes the affected request, related downstream decisions and outstanding links. Losing edit access clears assignments; restoring access does not automatically restore them. A workspace owner can assign themselves; this is not an independent dual-control or external identity system.

## Retention and storage

Under **Retention**, set `0` (default) to keep reviews until deleted, or 1–3650 days since the last saved document version. Expiry runs on save of the setting, at startup and every 30 seconds while running. Reading, assigning work and changing approval status do not extend retention. You can also delete an individual review immediately. This removes the whole review including history, saved policies and rounds. If that review was the last one linked to a matter project, retention also deletes the project record and its attachment files. Deleting the default sample resets it. Reload any other open copies. Accounts and the rolling activity log are separate. This does not erase backups, source imports, exported files, Word documents, downloaded or already displayed content, or guarantee physical secure erasure. Protected mode encrypts project records and attachments with the workspace key.

Protected documents and account/activity data use AES‑256‑GCM with a fresh nonce per write and authenticated workspace ID and filename. Filenames, sizes, modification times and the random workspace ID are visible. Passphrases are salted and hashed with scrypt (`N=32768, r=8, p=3`). The random 32-byte workspace key defaults to `~/.quill-keys/<workspace-id>.key`. To choose a separate destination, set `QUILL_KEY_FILE` to a new file outside the data and web folders before initialization and on every start. Do not confuse this with a TLS certificate key.

Back up the complete stopped workspace (including `workspace.id`) and separately protect its matching key. **PostgreSQL also requires a matching database backup**, the tenant marker and the entire `objects/` directory. Follow the [isolated recovery procedure](RECOVERY.md) and set `QUILL_DATABASE_URL` to the restored database. Point `QUILL_DATA` and `QUILL_KEY_FILE` at the restored folder and key and start with `--protected`. Do not reinitialize. Losing the key makes the encrypted data unreadable. Anyone with both the key and data, or control of the running OS user, can read them. Use a trusted local device, restricted filesystem permissions and encrypted disk. Never publish the data or key with the app.

## Sessions and Word

Sessions use random, server-held tokens in HttpOnly cookies and end after eight hours, sign-out, role changes or server restart. Sign out on shared computers. Same-origin tabs share a sign-in; use separate browser profiles or a private window to demonstrate two accounts. Sessions do not silently transfer between HTTP, HTTPS and Word's embedded browser. Sign out in each environment. Cookies are not isolated by port: only run alongside trusted local services. The HTTP listener is loopback only, not TLS. Do not expose, proxy or tunnel it.

For Word, use `node server.js --protected --word` with the trusted certificate setup in `docs/WORD.md`. `QUILL_CERT` and `QUILL_KEY` can supply TLS PEM file paths without the optional development certificate package. `QUILL_HTTPS_PORT` defaults to `3000`; changing it also requires matching manifest URLs. The task pane uses Office.js from Microsoft. Sign in inside the pane. HTTPS uses a Secure, partitioned, SameSite=None cookie for embedded hosts. Some hosts block embedded cookies; try a supported desktop host or use the standalone browser UI if sign-in does not persist.

Run `node --test tests/access.test.js` for the local HTTP, session, storage and role tests using temporary data and ephemeral ports.
