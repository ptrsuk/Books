import { useMemo, useSyncExternalStore } from "react";
import type { Annotation, BookState, Collection, InkRow, ProgressRow } from "../api/types";
import { accountKey, getApi, getSession } from "../session";
import { showToast } from "../ui/toasts";
import { SyncEngine } from "./engine";

let engine: SyncEngine | null = null;
let engineKey = "";

/** The sync engine for the signed-in account, started on first use. */
export function getSync(): SyncEngine {
  const session = getSession();
  if (!session) throw new Error("not signed in");
  const key = `${accountKey(session)}|${session.token}`;
  if (!engine || engineKey !== key) {
    engine?.stop();
    engine = new SyncEngine(getApi(), session.deviceId, `books.sync.${accountKey(session)}`);
    engineKey = key;
    // Said once each time it starts happening; the changes themselves wait and are sent when the clock is right.
    const started = engine;
    started.clockAhead.subscribe(() => {
      if (!started.clockAhead.get()) return;
      showToast(
        {
          title: "This device's date looks wrong",
          detail: "It is more than a day ahead of the server's, so your place and highlights from here are waiting. They will be sent once the date is right.",
        },
        { key: "clock-ahead", seconds: 15 },
      );
    });
    engine.start();
  }
  return engine;
}

export function stopSync() {
  engine?.stop();
  engine = null;
  engineKey = "";
}

export function useAllProgress(): Record<string, ProgressRow> {
  const sync = getSync();
  return useSyncExternalStore(sync.progress.subscribe, sync.progress.get);
}

/** An edition's highlights, notes and bookmarks, in reading order. */
export function useAnnotations(editionId: string): Annotation[] {
  const sync = getSync();
  const all = useSyncExternalStore(sync.annotations.subscribe, sync.annotations.get);
  return useMemo(
    () =>
      Object.values(all)
        .filter((annotation) => annotation.edition_id === editionId && !annotation.deleted)
        .sort((a, b) => place(a) - place(b) || a.created_at - b.created_at),
    [all, editionId],
  );
}

/** How far into the book an annotation sits, for ordering. */
function place(annotation: Annotation): number {
  const locations = (annotation.locator as { locations?: Record<string, unknown> }).locations;
  const total = locations?.totalProgression;
  if (typeof total === "number") return total;
  const position = locations?.position;
  return typeof position === "number" ? position : 0;
}

/** The user's shelves, oldest first. */
export function useCollections(): Collection[] {
  const sync = getSync();
  const all = useSyncExternalStore(sync.collections.subscribe, sync.collections.get);
  return useMemo(
    () =>
      Object.values(all)
        .filter((collection) => !collection.deleted)
        .sort((a, b) => a.created_at - b.created_at || a.name.localeCompare(b.name)),
    [all],
  );
}

/** What the user has said about each book, by work. */
export function useBookStates(): Record<string, BookState> {
  const sync = getSync();
  return useSyncExternalStore(sync.states.subscribe, sync.states.get);
}

/** The pages of an edition that carry handwriting with a picture to show, by 0-based page. */
export function useInk(editionId: string): Map<number, InkRow> {
  const sync = getSync();
  const all = useSyncExternalStore(sync.ink.subscribe, sync.ink.get);
  return useMemo(
    () =>
      new Map(
        Object.values(all)
          .filter((row) => row.edition_id === editionId && row.preview_size > 0)
          .map((row) => [row.page, row]),
      ),
    [all, editionId],
  );
}
