import { useSyncExternalStore } from "react";
import { useAppearance } from "../appearance";

const query = window.matchMedia("(prefers-color-scheme: dark)");
const subscribe = (listener: () => void) => {
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};

/** Whether the app is showing dark, from the setting or the system. */
export function useDark(): boolean {
  const system = useSyncExternalStore(subscribe, () => query.matches);
  const appearance = useAppearance();
  return appearance === "auto" ? system : appearance === "dark";
}
