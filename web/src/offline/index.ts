import { useSyncExternalStore } from "react";
import { accountKey, getApi, getSession } from "../session";
import { OfflineStore, type KeptEdition } from "./store";

export { OfflineStore, type KeptEdition } from "./store";

let store: OfflineStore | null = null;
let storeKey = "";

/** The books kept on this device for the signed-in account. */
export function getOffline(): OfflineStore {
  const session = getSession();
  if (!session) throw new Error("not signed in");
  const key = `${accountKey(session)}|${session.token}`;
  if (!store || storeKey !== key) {
    store?.close();
    store = new OfflineStore(getApi(), `books-offline:${accountKey(session)}`);
    storeKey = key;
  }
  return store;
}

export function closeOffline() {
  store?.close();
  store = null;
  storeKey = "";
}

export function useKept(): Record<string, KeptEdition> {
  const offline = getOffline();
  return useSyncExternalStore(offline.kept.subscribe, offline.kept.get);
}

export function useDownloading(): Record<string, number> {
  const offline = getOffline();
  return useSyncExternalStore(offline.downloading.subscribe, offline.downloading.get);
}
