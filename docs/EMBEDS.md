# Quill embed contract

Hosted widgets are iframe pages served by this Quill server. They call the existing `/api/v1` routes and keep the same citation rules as the desk and MCP tools. The Word task pane stays the Office embed at `/word.html`.

`QUILL_AI_KEY` stays optional. Cited answers and review findings quote recorded contract or handbook text. Unverified spans are dropped. If no verified source remains, the widget abstains.

## Widget URLs

| Kind | URL | What it does |
| --- | --- | --- |
| Contract summary | `/embed.html?kind=contract&id=sample` | Read-only title, lifecycle, and verified findings |
| Cited question | `/embed.html?kind=ask&id=sample` | Asks `POST /api/v1/qa` and shows verified quotes |
| Intake | `/embed.html?kind=intake&workflow=wf-mutual-nda` | Previews intake answers, then saves a draft only after Confirm intake |

```html
<iframe src="http://127.0.0.1:4180/embed.html?kind=contract&id=sample" title="Quill contract summary" width="100%" height="640"></iframe>
```

`/embed.html` may be framed by another page. The desk and `/word.html` keep their current framing rules. Widget requests run on the Quill origin, so they use the same session and matter access as the desk.

## API calls

- Contract summary reads `GET /api/v1/contracts/:id`, `GET /api/v1/contracts/:id/review`, and `GET /api/v1/contracts/:id/lifecycle`.
- Cited question posts `POST /api/v1/qa`.
- Intake reads `GET /api/v1/intake`. `POST /api/v1/intake` with `confirmed: false` previews the evaluation and does not save a session. `confirmed: true` saves a draft intake.

## Parent messages

A widget posts to its parent on the Quill origin:

```js
{ source: "quill-embed", type: "ready" | "answer" | "intake-preview" | "intake-confirmed", kind }
```

Check `event.origin` and `event.data.source` before using a message. Widgets do not send email, approval links, or signature requests.

## What stays outside this contract

- The Word task pane remains the Office embed.
- Chat, CRM, and procurement connectors stay outside these widgets.
- A host page on another origin loads the iframe. The widget document then calls `/api/v1` on the Quill origin.
