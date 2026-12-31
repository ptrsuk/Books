import { describe, expect, it } from "vitest";
import { amount, charged, estimateLine, monthLine, short, usedLine } from "./usage";

const sum = { requests: 63, tokens_in: 240_000, tokens_out: 10_400, cost: 0.21, worth: 0.21 };
const free = { ...sum, cost: 0 };

describe("what was used, in words", () => {
  it("keeps counts short", () => {
    expect([0, 950, 1000, 12_340, 99_960, 250_400, 999_600, 1_240_000].map(short)).toEqual(["0", "950", "1k", "12.3k", "100k", "250k", "1M", "1.2M"]);
    expect(amount(sum)).toBe("63 requests · 250k tokens");
    expect(amount({ requests: 1, tokens_in: 900, tokens_out: 50 })).toBe("1 request · 950 tokens");
    expect(amount({ requests: 0, tokens_in: 900, tokens_out: 50 })).toBe("950 tokens");
  });

  it("never shows money that is not charged", () => {
    expect(charged("free", 0)).toBe("nothing charged");
    expect(usedLine({ plan: "free", tokens_in: 1000, tokens_out: 100, cost: 0 })).toBe("Free plan · 1.1k tokens · nothing charged");
    expect(usedLine({ plan: "paid", tokens_in: 1000, tokens_out: 100, cost: 0.002 })).toBe("1.1k tokens · less than $0.01");
    expect(monthLine("free", free, 5)).toBe("Nothing charged. On a paid plan it would be $0.21");
    expect(monthLine("free", sum, null)).toBe("$0.21, all of it from before this plan");
    expect(monthLine("home", { ...free, worth: 0 }, null)).toBe("Nothing charged");
    expect(estimateLine("free", { requests: 66, tokens_in: 240_000, tokens_out: 10_000, cost: 0 })).toBe("It takes about 66 requests and 250k tokens of the free plan, and nothing is charged.");
  });

  it("says so when the plan or the price is not known", () => {
    expect(monthLine("unknown", sum, null)).toBe("Up to $0.21");
    expect(monthLine("unknown", free, null)).toBe("Price not known");
    expect(charged("unknown", 0)).toBe("price not known");
    expect(estimateLine("unknown", { tokens_in: 1, tokens_out: 1, cost: 0.05 })).toBe("This costs up to $0.05, once, or nothing if the key is on the free plan.");
    expect(estimateLine("paid", { tokens_in: 900, tokens_out: 0 })).toBe("It takes about 900 tokens; the price of the model is not set.");
  });

  it("measures what is charged against the limit", () => {
    expect(monthLine("paid", sum, 5)).toBe("$0.21 of $5.00");
    expect(monthLine("paid", free, 2)).toBe("$0.00 of $2.00");
    expect(estimateLine("paid", { tokens_in: 1, tokens_out: 1, cost: 0.05 })).toBe("This costs about $0.05, once.");
    // A server from before plans were known.
    expect(estimateLine(undefined, { tokens_in: 1, tokens_out: 1, cost: 0.05 })).toBe("This costs about $0.05, once.");
  });
});
