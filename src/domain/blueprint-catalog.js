// Browser-safe blueprint catalog helpers. File readers stay in blueprints.js.

export const BLUEPRINT_SCOPES = Object.freeze([
  ["all", "All"],
  ["my", "My"],
  ["org", "Org"],
  ["community", "Community"],
]);

export function blueprintVisibleInScope(blueprint, scope, { name, username } = {}) {
  if (!blueprint) return false;
  if (scope === "all" || !scope) return true;
  if (scope === "org") return blueprint.scope === "org";
  if (scope === "community") return blueprint.scope === "community";
  if (scope === "my") {
    if (blueprint.scope !== "my") return false;
    if (!username && !name) return true;
    return blueprint.ownerUsername === username || blueprint.owner === name;
  }
  return true;
}
