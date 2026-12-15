import { useSyncExternalStore } from "react";
import type { ProgressRow } from "../api/types";
import { accountKey, getApi, getSession } from "../session";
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

export function useProgress(editionId: string): ProgressRow | undefined {
  return useAllProgress()[editionId];
}
