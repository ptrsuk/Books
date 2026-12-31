import type { AiBook, At } from "./notes";

export type AiProvider = "google" | "openrouter" | "anthropic" | "openai" | "ollama" | "custom";

/** How the service is paid for; unknown when nobody said and it does not tell. */
export type AiPlan = "free" | "paid" | "home" | "unknown";

export interface AiSum {
  requests: number;
  tokens_in: number;
  tokens_out: number;
  /** Dollars charged. */
  cost: number;
  /** Dollars it would come to at the price of the model. */
  worth: number;
}

/** What one answer took. */
export interface AiUsed {
  plan: AiPlan;
  tokens_in: number;
  tokens_out: number;
  cost: number;
}

export interface AiUsage {
  today: AiSum;
  month: AiSum;
  /** book, question, test, or before. */
  by: (AiSum & { what: string })[];
  models: (AiSum & { provider: AiProvider; model: string; plan: AiPlan })[];
  /** The latest first. */
  months: (AiSum & { month: string })[];
  /** What the service itself says of the key, where it does. Dollars. */
  account: {
    used_today: number;
    used_month: number;
    limit: number | null;
    left: number | null;
    free_used: number | null;
    free_limit: number | null;
  } | null;
}

export interface AiAbout {
  /** A service is set up on this server. */
  on: boolean;
  /** This person may ask it things. */
  allowed: boolean;
  model?: string;
  /** Where the text goes, such as openrouter.ai. */
  host?: string;
  /** Missing from a server that does not know of plans. */
  plan?: AiPlan;
  /** Administrators only. */
  settings?: {
    provider: AiProvider;
    base_url: string | null;
    has_key: boolean;
    model: string;
    /** Dollars for a million tokens. */
    price_in: number | null;
    price_out: number | null;
    month_limit: number | null;
    everyone: boolean;
    spent: { month: string } & AiSum;
  };
}

export interface AiDraft {
  /** null turns it off and forgets the key. */
  provider: AiProvider | null;
  base_url?: string | null;
  /** Left out: the key the server already has. */
  api_key?: string;
  model?: string;
  price_in?: number | null;
  price_out?: number | null;
  month_limit?: number | null;
  everyone?: boolean;
  /** For a service that has both. */
  plan?: "free" | "paid";
}

export interface AiModel {
  id: string;
  name: string;
  price_in?: number;
  price_out?: number;
  recommended: boolean;
}

export interface AiTest {
  summary: string;
  names: string[];
  ms: number;
  used?: AiUsed;
}

export interface AiBookAbout {
  book: AiBook | null;
  estimate?: { requests?: number; tokens_in: number; tokens_out: number; cost?: number };
}

export type AskKind = "who" | "recent" | "chapter" | "story" | "recap" | "question";

export interface AiAsk {
  kind: AskKind;
  at: At;
  from?: At;
  text?: string;
  before?: { question: string; answer: string }[];
}

export interface AiAnswer {
  answer: string;
  places: { number: number; text: string; href?: string; offset?: number; progression?: number; percent: number; audio_ms?: number }[];
  /** Missing for an answer given before, which took nothing. */
  used?: AiUsed;
}
