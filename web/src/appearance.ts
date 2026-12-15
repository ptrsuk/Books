import { persistentStore, useStore } from "./store";

export type Appearance = "auto" | "light" | "dark";

const appearance = persistentStore<Appearance>("books.appearance", "auto");

function apply() {
  const value = appearance.get();
  if (value === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = value;
}
apply();
appearance.subscribe(apply);

export const useAppearance = () => useStore(appearance);
export const setAppearance = (value: Appearance) => appearance.set(value);
