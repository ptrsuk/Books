// The merge rule, the same one the server applies (docs/api.md, "The merge
// rule"). It is pinned by shared/sync-vectors.json, which this file's test
// runs, so the browser, the apps and the server always agree.

export const MAX_FUTURE_MS = 86_400_000;

export type Decision =
  | { result: "applied" }
  | { result: "stale" }
  | { result: "rejected"; reason: "clock_too_far_ahead" | "invalid_timestamp" };

export function decide(
  storedUpdatedAt: number | null | undefined,
  incomingUpdatedAt: number,
  now: number,
): Decision {
  if (!Number.isFinite(incomingUpdatedAt) || incomingUpdatedAt < 0) {
    return { result: "rejected", reason: "invalid_timestamp" };
  }
  if (incomingUpdatedAt > now + MAX_FUTURE_MS) {
    return { result: "rejected", reason: "clock_too_far_ahead" };
  }
  if (storedUpdatedAt == null || incomingUpdatedAt > storedUpdatedAt) {
    return { result: "applied" };
  }
  return { result: "stale" };
}
