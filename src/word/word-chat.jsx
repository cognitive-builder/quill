import { useMemo, useState } from "react";
import { ArrowUp, MessageSquare } from "lucide-react";
import { useDesk, response } from "../client/ui.jsx";
import { numberedCitations, placeholderWarnings } from "../domain/word-review.js";

const prompts = [
  "What is the liability cap?",
  "When do we need to give notice to terminate?",
  "Summarize the key terms.",
];

export default function WordChat() {
  const { doc, reveal, focus } = useDesk();
  const warnings = useMemo(() => placeholderWarnings(doc), [doc]);
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function ask(text) {
    const next = text.trim();
    if (!next || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await response("/api/assist?id=" + encodeURIComponent(doc.id), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: next }),
      });
      setTurns((prev) => [
        ...prev,
        {
          question: next,
          message: result.message,
          citations: numberedCitations(result.evidence || []),
          revision: result.revision,
        },
      ]);
      setQuestion("");
    } catch (err) {
      setError(err.message || "Could not answer from this contract.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="wordChat" aria-label="Chat">
      {warnings.length > 0 && (
        <div className="wordPlaceholderWarn" role="status">
          <strong>Unfilled placeholders</strong>
          <p>
            {warnings.length} template {warnings.length === 1 ? "blank remains" : "blanks remain"} in this
            draft. Complete or remove them before execution.
          </p>
          <ul>
            {warnings.map((issue) => (
              <li key={issue.id}>
                <button
                  type="button"
                  className="issueSource"
                  onClick={() =>
                    focus(issue.clauseId, {
                      evidence: { start: issue.start, end: issue.end, quote: issue.quote },
                    })
                  }
                >
                  {issue.title}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="wordChatLog" role="log" aria-label="Chat answers">
        {!turns.length && (
          <div className="wordChatStart">
            <MessageSquare size={22} />
            <p>Ask about this contract. Answers quote the accepted text and stay local when AI is off.</p>
            <div className="wordChatPrompts">
              {prompts.map((prompt) => (
                <button key={prompt} type="button" disabled={busy} onClick={() => ask(prompt)}>
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        )}
        {turns.map((turn, index) => (
          <article key={`${turn.revision}-${index}`} className="wordChatTurn">
            <small>You</small>
            <p>{turn.question}</p>
            <small>Quill</small>
            <p>{turn.message}</p>
            {turn.citations.length > 0 && (
              <ol className="wordCitations">
                {turn.citations.map((citation) => (
                  <li key={`${citation.clauseId}-${citation.n}`}>
                    <button type="button" onClick={() => reveal(citation)}>
                      <b>[{citation.n}]</b> {citation.heading || `¶ ${citation.paragraph}`}
                    </button>
                    <q>{citation.quote}</q>
                  </li>
                ))}
              </ol>
            )}
          </article>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      <form
        className="wordChatForm"
        onSubmit={(event) => {
          event.preventDefault();
          ask(question);
        }}
      >
        <input
          aria-label="Ask about this contract"
          value={question}
          maxLength={500}
          disabled={busy}
          placeholder="Ask to explain a clause…"
          onChange={(event) => setQuestion(event.target.value)}
        />
        <button className="primary" type="submit" disabled={busy || !question.trim()} aria-label="Send question">
          <ArrowUp size={16} />
        </button>
      </form>
    </section>
  );
}
