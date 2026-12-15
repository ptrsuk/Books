import { useEffect, useSyncExternalStore } from "react";
import type { Edition, EditionKind, ProgressRow, Work } from "../api/types";
import { accountKey, getApi, getSession } from "../session";
import { Store } from "../store";
import { getOffline, OfflineStore } from "../offline";
import { getSync } from "../sync";
import { showToast } from "../ui/toasts";
import { dropList, readList, writeList } from "./cache";

interface LibraryState {
  works: Work[];
  /** The library version the list was fetched at, or -1 if never. */
  version: number;
  loading: boolean;
  error: string | null;
}

let store: Store<LibraryState> | null = null;
let storeKey = "";

function libraryStore(): Store<LibraryState> {
  const session = getSession();
  if (!session) throw new Error("not signed in");
  const key = `books.library.${accountKey(session)}`;
  if (store && storeKey === key) return store;
  let state: LibraryState = { works: [], version: -1, loading: false, error: null };
  try {
    // The last list seen is shown at once, then refreshed.
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved?.works) state = { ...state, works: saved.works, version: saved.version ?? -1 };
  } catch {
    // No usable copy: fetch.
  }
  const made = new Store(state);
  store = made;
  storeKey = key;
  if (state.version === -1) {
    // A big library keeps its copy in IndexedDB, which answers a moment later.
    void readList<{ works: Work[]; version: number }>(key).then((saved) => {
      if (saved?.works && made.get().version === -1) {
        // The version stays unknown, so the fetch already under way still lands.
        made.set((now) => ({ ...now, works: saved.works }));
      }
    });
  }
  return store;
}

/** The works already loaded, without subscribing to changes. */
export const cachedWorks = (): Work[] => libraryStore().get().works;

let fetching: Promise<void> | null = null;

export function refreshLibrary(): Promise<void> {
  const target = libraryStore();
  const key = storeKey;
  fetching ??= (async () => {
    target.set((state) => ({ ...state, loading: true }));
    try {
      const list = await getApi().works();
      target.set({ works: list.works, version: list.library_version, loading: false, error: null });
      // A book kept on this device whose file has since changed is fetched again.
      if (OfflineStore.supported) {
        void getOffline()
          .refresh(list.works)
          .then((refreshed) => {
            if (refreshed.length > 0) {
              showToast({
                title: refreshed.length === 1 ? "A downloaded book was updated" : "Downloaded books were updated",
                detail: "The library has a newer file, so the copy kept here was fetched again.",
              });
            }
          })
          .catch(() => {});
      }
      try {
        localStorage.setItem(key, JSON.stringify({ works: list.works, version: list.library_version }));
        void dropList(key);
      } catch {
        // Too big for localStorage: IndexedDB takes it.
        localStorage.removeItem(key);
        void writeList(key, { works: list.works, version: list.library_version });
      }
    } catch (error) {
      target.set((state) => ({
        ...state,
        loading: false,
        error: error instanceof Error ? error.message : "The library could not be loaded.",
      }));
    }
  })().finally(() => {
    fetching = null;
  });
  return fetching;
}

/** The library, kept in step with the server's library version. */
export function useLibrary(): LibraryState {
  const target = libraryStore();
  const sync = getSync();
  const state = useSyncExternalStore(target.subscribe, target.get);
  const serverVersion = useSyncExternalStore(sync.libraryVersion.subscribe, sync.libraryVersion.get);
  useEffect(() => {
    const current = target.get();
    if (current.version === -1 || (serverVersion > 0 && serverVersion !== current.version)) {
      void refreshLibrary();
    }
  }, [target, serverVersion]);
  return state;
}

export function findEdition(works: Work[], editionId: string): { work: Work; edition: Edition } | null {
  for (const work of works) {
    const edition = work.editions.find((e) => e.id === editionId);
    if (edition) return { work, edition };
  }
  return null;
}

/** The most recent position across a work's editions. */
export function latestProgress(work: Work, progress: Record<string, ProgressRow>): ProgressRow | undefined {
  let latest: ProgressRow | undefined;
  for (const edition of work.editions) {
    const row = progress[edition.id];
    if (row && (!latest || row.updated_at > latest.updated_at)) latest = row;
  }
  return latest;
}

export const kindLabel: Record<EditionKind, string> = { epub: "Book", pdf: "PDF", audio: "Audiobook" };

/** The edition to open when a work is tapped: the one last used, else text first. */
export function preferredEdition(work: Work, progress: Record<string, ProgressRow>): Edition | undefined {
  const last = latestProgress(work, progress);
  if (last) {
    const edition = work.editions.find((e) => e.id === last.edition_id);
    if (edition) return edition;
  }
  const order: EditionKind[] = ["epub", "pdf", "audio"];
  return [...work.editions].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0];
}

export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  if (hours === 0) return `${minutes} min`;
  return `${hours} hr ${minutes % 60} min`;
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatSize(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))} KB`;
}
