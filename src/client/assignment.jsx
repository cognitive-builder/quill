import { useState } from "react";
import { accountLabel } from "./insights-data.js";

// Only an owner receives the matter-scoped directory from the server.
export default function Assignment({ accounts, current, label, busy, onAssign, warning }) {
  const [selected, select] = useState(current || "");
  if (!accounts) return null;
  const changed = selected && selected !== current && accounts.some((a) => a.username === selected);
  return (
    <form className="accountAssignment" onSubmit={(e) => {
      e.preventDefault();
      if (changed && !busy) onAssign({ username: selected, expectedUsername: current ?? null });
    }}>
      <label>
        {label}
        <select value={selected} onChange={(e) => select(e.target.value)} disabled={busy}>
          {!current && <option value="" disabled>Choose account</option>}
          {accounts.map(({ name, username }) => (
            <option key={username} value={username}>{accountLabel(name, username)}</option>
          ))}
        </select>
      </label>
      <button type="submit" className="outline" disabled={busy || !changed}>
        {current ? "Reassign" : "Assign"}
      </button>
      {changed && warning && <p className="clmSub" role="status">{warning}</p>}
    </form>
  );
}
