// Managing a route or extraction is distinct from deciding one of its tasks.
// A workspace owner may manage any visible matter, not act as its assignee.
export function managesMatter(actor, ownerUsername) {
  return actor.role === "owner" ||
    (actor.role === "reviewer" && Boolean(ownerUsername) && actor.username === ownerUsername);
}

export function mayDecide(actor, username) {
  return ["owner", "reviewer"].includes(actor.role) &&
    (actor.protectedMode === false || (Boolean(username) && actor.username === username));
}
