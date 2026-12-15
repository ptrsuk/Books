import { describe, expect, it } from "vitest";
import vectors from "../../../shared/sync-vectors.json";
import { decide, MAX_FUTURE_MS } from "./merge";

describe("merge rule", () => {
  it("uses the shared limit for clocks that run ahead", () => {
    expect(MAX_FUTURE_MS).toBe(vectors.max_future_ms);
  });

  for (const c of vectors.cases) {
    it(c.name, () => {
      const decision = decide(c.stored_updated_at, c.incoming_updated_at, c.now);
      expect(decision.result).toBe(c.expect);
      if (decision.result === "rejected") expect(decision.reason).toBe(c.reason);
    });
  }
});
