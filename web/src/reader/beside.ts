import { useSyncExternalStore } from "react";
import { persistentStore, useStore } from "../store";

const wide = window.matchMedia("(min-width: 1000px)");
/** Room for the page with a panel on either side. */
const wider = window.matchMedia("(min-width: 1320px)");
const watch = (query: MediaQueryList) => (listener: () => void) => {
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
const subscribe = watch(wide);
const subscribeWider = watch(wider);
const beside = persistentStore("books.reader.beside", false);
const about = persistentStore("books.reader.aboutBeside", false);
export function keepBeside(keep: boolean) {
  beside.set(keep);
  if (keep && !wider.matches) about.set(false);
}
/** Who and what the page tells of, on its other side. */
export function keepAbout(keep: boolean) {
  about.set(keep);
  if (keep && !wider.matches) beside.set(false);
}

/** The same for the people and the story: null where there is no room beside the page. */
export function useAboutBeside(): boolean | null {
  const room = useSyncExternalStore(subscribe, () => wide.matches);
  const both = useSyncExternalStore(subscribeWider, () => wider.matches);
  const wanted = useStore(about);
  const contents = useStore(beside);
  // Both were wanted in a wider window: the contents stay.
  return room ? wanted && (both || !contents) : null;
}

/** Whether the contents stay open beside the page: null where the window is too narrow for both. */
export function useBeside(): boolean | null {
  const room = useSyncExternalStore(subscribe, () => wide.matches);
  const wanted = useStore(beside);
  return room ? wanted : null;
}
