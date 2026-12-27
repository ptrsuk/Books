import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import { dropList, dropLists, readList, writeList } from "../library/cache";
import { accountKey, getApi, getSession } from "../session";
import { persistentStore, useStore } from "../store";
import type { BookNotes } from "./notes";
import type { AiAbout } from "./types";

const OFF: AiAbout = { on: false, allowed: false };

/** What the server last said about its AI service, and to whom. */
const about = persistentStore<{ account: string; about: AiAbout }>("books.ai", { account: "", about: OFF });

const account = () => {
  const session = getSession();
  return session ? accountKey(session) : "";
};

export function learnAi(found: AiAbout) {
  // The settings are for the settings page; they are not kept.
  const { settings: _, ...rest } = found;
  about.set({ account: account(), about: rest });
}

export async function refreshAi(): Promise<void> {
  try {
    learnAi(await getApi().ai());
  } catch (error) {
    // A server from before this existed. Out of reach, what it said last stands.
    if (error instanceof ApiError && error.status === 404) learnAi(OFF);
  }
}

/** Whether there is a service to ask, known at once and then checked. */
export function useAi(): AiAbout {
  const kept = useStore(about);
  useEffect(() => void refreshAi(), []);
  return kept.account === account() ? kept.about : OFF;
}

const PREFIX = "ai-notes.";
const keyOf = (editionId: string) => `${PREFIX}${account()}.${editionId}`;

/** Fetches what is known of a book, and keeps it here for reading without a connection. Null when nothing was read ahead. */
export async function fetchNotes(editionId: string): Promise<BookNotes | null> {
  try {
    const found = await getApi().aiNotes(editionId);
    void writeList(keyOf(editionId), found);
    return found;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 409)) {
      void dropList(keyOf(editionId));
      return null;
    }
    throw error;
  }
}

/** What is kept on this device belongs to the account, and so do these. */
export const forgetNotes = () => dropLists(PREFIX);

const WORKING = new Set(["queued", "running"]);

/** What is known of a book: from this device at once, then from the server, and again while it is still being read. */
export function useNotes(editionId: string, on: boolean): { notes: BookNotes | null; reload: () => void } {
  const [notes, setNotes] = useState<BookNotes | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => setNotes(null), [editionId]);
  useEffect(() => {
    let alive = true;
    let answered = false;
    void readList<BookNotes>(keyOf(editionId)).then((kept) => {
      if (alive && kept && !answered) setNotes(kept);
    });
    if (on) {
      void fetchNotes(editionId).then(
        (found) => {
          answered = true;
          if (alive) setNotes(found);
        },
        () => {},
      );
    }
    return () => {
      alive = false;
    };
  }, [editionId, on, round]);
  const working = on && notes !== null && WORKING.has(notes.state);
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => setRound((n) => n + 1), 20_000);
    return () => window.clearInterval(timer);
  }, [working]);
  return { notes, reload: () => setRound((n) => n + 1) };
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : "That did not work. Try again.");

/** An amount of money, small ones too. */
export function dollars(cost: number): string {
  if (cost === 0) return "free";
  if (cost < 0.01) return "less than $0.01";
  return `$${cost.toFixed(2)}`;
}
