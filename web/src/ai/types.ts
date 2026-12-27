import type { AiBook, At } from "./notes";

export type AiProvider = "google" | "openrouter" | "anthropic" | "openai" | "ollama" | "custom";

export interface AiAbout {
  /** A service is set up on this server. */
  on: boolean;
  /** This person may ask it things. */
  allowed: boolean;
  model?: string;
  /** Where the text goes, such as openrouter.ai. */
  host?: string;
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
    spent: { month: string; tokens_in: number; tokens_out: number; cost: number };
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
}

export interface AiBookAbout {
  book: AiBook | null;
  estimate?: { tokens_in: number; tokens_out: number; cost?: number };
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
}
