# Quill quick start

Clone the public repository, start the local demo with cited AI off, and try the first review path.

**Author:** Sashi Kumar Nagulakonda  
**Benchmark:** Gavel  
**Repository:** https://github.com/cognitive-builder/quill

Requires **Node.js 22+**. Use fictional data only. The local demo needs no sign-in.

## Clone and run

```sh
git clone https://github.com/cognitive-builder/quill.git
cd quill
npm ci
unset QUILL_AI_KEY QUILL_AI_ENDPOINT OPENAI_API_KEY QUILL_AI_PROVIDER
QUILL_DATA="$(mktemp -d)" QUILL_DEMO=1 PORT=4173 node server.js
```

Open **http://localhost:4173**. Keep the terminal running. Never open the HTML files as `file://`.

If port 4173 is already in use, set another `PORT` and open that URL. The listener binds to loopback only.

`QUILL_AI_KEY` stays optional. Leave it unset for this walk. Deterministic review, playbooks, Ask Quill local citations, and the handbook work with the key unset.

For the PostgreSQL demo, see [POSTGRES.md](POSTGRES.md) and `npm run demo`. The file-backed command above is enough for a first walk.

## What to try first

1. **Home.** Confirm the date, **Good morning** / **Good afternoon** / **Good evening** greeting, and the Daily brief chips: Urgent items, Pending approval steps, With counterparties, Open renewals.
2. **Sample MSA.** Open **Master Services Agreement** from Recent contracts, or `/?id=sample`. Read ranked issues, the payment markup, and **Scope disclosure**.
3. **Send the redline.** Click **Export**. Stay on **Counterparty**. Read the pre-flight proof, dated file name, and cover-email draft. Quill does not send the email.
4. **Ask Quill.** Open **Ask Quill**, confirm **Local mode**, ask `Which contracts renew automatically?`, then ask `What is the market-standard liability cap for SaaS contracts?` The market question abstains.
5. **Hidden redline.** From Home **Returned drafts**, open **Aster Grove · Voice Recognition API License** and read **Hidden/Untracked Redline Alert**.
6. **Handbook.** Open **Handbook** for the glossary, procedures, and scenarios that match this workspace.

The empty demo folder loads the synthetic portfolio, including **Q4 Enterprise Review Matrix**. Existing data is never reset on startup. Point `QUILL_DATA` at a new folder for a fresh walkthrough.

## Next reading

- [README.md](../README.md) — product overview
- [quill-platform-handbook.md](quill-platform-handbook.md) — in-app Handbook source
- [ACCESS.md](ACCESS.md) — local demo versus protected workspace
- [WORD.md](WORD.md) — Word add-in runbook
- [API.md](API.md) — REST API and MCP
- [architecture/README.md](architecture/README.md) — architecture of this build
