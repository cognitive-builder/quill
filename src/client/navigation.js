import { useEffect, useState } from "react";

// Query routes keep old /?id=... matter and /word.html links valid without
// requiring a catch-all rewrite in front of the API or Office add-in.
export function readRoute(search = location.search) {
  const params = Object.fromEntries(new URLSearchParams(search));
  // A saved session is an intake continuation, even if an older Workflows link
  // still names that page. A workflow id alone can stay on Workflows.
  const intakeLink = params.session || (params.workflow && params.view !== "workflows");
  const legacy = params.id ? "review" : intakeLink ? "intake" : "home";
  const view = params.session ? "intake" : params.view || legacy;
  return { ...params, view };
}

// Use the same canonical target for a card, queue row and bell reminder.
// A source id only has meaning inside its matter and task type.
export function taskRoute(kind, id, sourceId) {
  if (kind === "approval") return ["approvals", { id, tab: "approvals", stepId: sourceId }];
  if (kind === "obligation") return ["obligations", { id, obligationId: sourceId }];
  if (kind === "hidden_redline") return ["review", { id, panel: "rounds", issue: sourceId }];
  if (kind === "clause" && sourceId) return ["review", { id, clause: sourceId }];
  return ["review", { id }];
}

// A workspace page may have a loaded review in the background. Only a desk,
// an explicit assistant link or an individual task selects a contract to ask about.
export function assistantMatter(route) {
  return route.view === "review" || route.view === "assistant" ||
    (route.view === "approvals" && route.stepId) || (route.view === "obligations" && route.obligationId)
    ? route.id : undefined;
}

// Review Desk resumes an explicit matter or the last desk opened in this session.
// A background sample loaded for Home is not a selected contract.
export function reviewMatter(route, lastReviewId) {
  return route.id || lastReviewId || undefined;
}

export function draftingMatter(route, lastReviewId) {
  return route.id || lastReviewId || undefined;
}

export function pageParams(view, docId, params = {}) {
  const scoped = ["review", "draft", "approvals", "portfolio", "playbooks", "obligations", "specialists"].includes(view);
  return { ...(scoped && { id: docId }), ...params };
}

export function locationFor(view, params = {}) {
  const search = new URLSearchParams();
  if (view !== "home" && view !== "review") search.set("view", view);
  for (const [key, value] of Object.entries(params)) {
    if (key !== "view" && value != null && value !== "") search.set(key, value);
  }
  // Review without a matter is its own workspace page. Home stays `/`.
  if (view === "review" && !search.has("id")) search.set("view", "review");
  return search.size ? `/?${search}` : "/";
}

export function useNavigation(close, current) {
  const [route, setRoute] = useState(readRoute);
  function apply() {
    close();
    setRoute(readRoute());
  }
  useEffect(() => {
    window.addEventListener("popstate", apply);
    return () => window.removeEventListener("popstate", apply);
  }, []);
  function navigate(view, params = {}, { replace = false, keepDialog = false } = {}) {
    // Keep a matter only when this page or the caller already named one.
    // The review loaded behind Home is not a workspace selection.
    const next = locationFor(view, pageParams(view, params.id || readRoute().id, params));
    if (next !== location.pathname + location.search) {
      history[replace ? "replaceState" : "pushState"](null, "", next);
    }
    if (keepDialog) setRoute(readRoute());
    else apply();
  }
  return { route, navigate };
}
