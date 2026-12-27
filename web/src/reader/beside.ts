import { useSyncExternalStore } from "react";
import { persistentStore, useStore } from "../store";

const wide = window.matchMedia("(min-width: 1000px)");
const subscribe = (listener: () => void) => {
  wide.addEventListener("change", listener);
  return () => wide.removeEventListener("change", listener);
};
const beside = persistentStore("books.reader.beside", false);
export const keepBeside = (keep: boolean) => beside.set(keep);

/** Whether the contents stay open beside the page: null where the window is too narrow for both. */
export function useBeside(): boolean | null {
  const room = useSyncExternalStore(subscribe, () => wide.matches);
  const wanted = useStore(beside);
  return room ? wanted : null;
}
