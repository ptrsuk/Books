import { useSyncExternalStore } from "react";
import { useAppearance } from "../appearance";

const query = window.matchMedia("(prefers-color-scheme: dark)");
const subscribe = (listener: () => void) => {
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};

/** Whether pages are to be dark, from the setting or the system. The colours of a book say nothing about that. */
export function useDark(): boolean {
  const system = useSyncExternalStore(subscribe, () => query.matches);
  const appearance = useAppearance();
  return appearance === "auto" || appearance === "book" ? system : appearance === "dark";
}
