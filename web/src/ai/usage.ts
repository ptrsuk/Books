import { dollars } from "./data";
import type { AiPlan, AiProvider, AiSum, AiUsed } from "./types";

// How the plan and what was used are put into words, the same everywhere.

export const PLANS: Record<AiPlan, string> = {
  free: "Free plan",
  paid: "Paid by use",
  home: "At home, free",
  unknown: "Plan not known",
};

/** What the plan means, under its name. */
export function aboutPlan(plan: AiPlan, provider: AiProvider): string {
  switch (plan) {
    case "free":
      return provider === "google"
        ? "Google charges nothing, but allows only so many requests a day. When they are used up, Burrow waits and goes on by itself."
        : "This model costs nothing. The service may allow only so many requests a day.";
    case "paid":
      return "Every request is charged to your account with the service. There is no subscription, and none you have elsewhere covers it.";
    case "home":
      return "It runs on a computer of your own, so nothing is charged.";
    case "unknown":
      return provider === "google"
        ? "Google has a free plan and a paid one, and does not say which a key is on. Press Change and choose it. Until then the dollars here are what it would cost on the paid one."
        : "Burrow does not know the price of this model. Press Change and fill it in, or 0 if it is free.";
  }
}

/** Where the service shows its own count, its limits and the bill. */
export const SERVICE_PAGES: Partial<Record<AiProvider, { url: string; label: string }>> = {
  google: { url: "https://aistudio.google.com/usage", label: "Usage and limits at Google" },
  openrouter: { url: "https://openrouter.ai/activity", label: "Activity at OpenRouter" },
  anthropic: { url: "https://platform.claude.com/usage", label: "Usage at Anthropic" },
  openai: { url: "https://platform.openai.com/usage", label: "Usage at OpenAI" },
};

export const WHAT: Record<string, string> = {
  book: "Preparing books",
  question: "Questions and summaries",
  test: "Tests in these settings",
  before: "Before Burrow kept count by kind",
};

/** 950, 12.3k, 1.2M. */
export function short(count: number): string {
  if (count < 1000) return String(count);
  const [size, unit] = count < 999_500 ? [count / 1000, "k"] : [count / 1e6, "M"];
  return `${size < 99.95 ? Number(size.toFixed(1)) : Math.round(size)}${unit}`;
}

type Tokens = { tokens_in: number; tokens_out: number };

const tokens = (used: Tokens) => `${short(used.tokens_in + used.tokens_out)} tokens`;

/** "63 requests · 250k tokens". */
export function amount(used: Tokens & { requests: number }): string {
  // From before requests were counted there are only tokens.
  if (used.requests === 0 && used.tokens_in > 0) return tokens(used);
  return `${used.requests.toLocaleString("en-US")} request${used.requests === 1 ? "" : "s"} · ${tokens(used)}`;
}

/** What was charged. */
export function charged(plan: AiPlan | null | undefined, cost: number): string {
  if (cost > 0) return plan === "unknown" ? `up to ${dollars(cost)}` : dollars(cost);
  if (plan === "unknown" || !plan) return "price not known";
  return plan === "paid" ? "$0.00" : "nothing charged";
}

/** Under an answer: "Free plan · 1.1k tokens · nothing charged". */
export function usedLine(used: AiUsed): string {
  if (used.plan === "home") return `At home · ${tokens(used)} · free`;
  return [...(used.plan === "free" ? [PLANS.free] : []), tokens(used), charged(used.plan, used.cost)].join(" · ");
}

/** What a month's use came to, in one sentence. */
export function monthLine(plan: AiPlan, month: AiSum, limit: number | null): string {
  const most = limit !== null && (plan === "paid" || plan === "unknown") ? ` of $${limit.toFixed(2)}` : "";
  if (month.cost > 0 && (plan === "free" || plan === "home")) return `${dollars(month.cost)}, all of it from before this plan`;
  if (month.cost > 0 || most) {
    return `${plan === "unknown" ? "Up to " : ""}${month.cost > 0 ? dollars(month.cost) : "$0.00"}${most}`;
  }
  if (plan === "unknown") return "Price not known";
  if (plan === "paid") return "$0.00";
  return `Nothing charged${plan === "free" && month.worth > 0 ? `. On a paid plan it would be ${dollars(month.worth)}` : ""}`;
}

/** What reading a book ahead will take. */
export function estimateLine(plan: AiPlan | undefined, estimate: { requests?: number; tokens_in: number; tokens_out: number; cost?: number }): string {
  const cost = estimate.cost;
  if (plan === "home") return "It runs on your own computer and costs nothing.";
  if (plan === "free") return `It takes about ${amount({ requests: estimate.requests ?? 0, ...estimate }).replace(" · ", " and ")} of the free plan, and nothing is charged.`;
  if (!cost) return plan ? `It takes about ${tokens(estimate)}; the price of the model is not set.` : "";
  if (plan === "unknown") return `This costs up to ${dollars(cost).replace("less than ", "")}, once, or nothing if the key is on the free plan.`;
  return `This costs ${cost < 0.01 ? "" : "about "}${dollars(cost)}, once.`;
}
