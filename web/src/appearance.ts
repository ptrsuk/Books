import { persistentStore, useStore } from "./store";

/** "book" takes its colours from the cover of the book in hand (look.ts). */
export type Appearance = "book" | "auto" | "light" | "dark";

export const APPEARANCES: { value: Appearance; label: string }[] = [
  { value: "book", label: "From the book" },
  { value: "auto", label: "Automatic" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const appearance = persistentStore<Appearance>("books.appearance", "book");

function apply() {
  const value = appearance.get();
  const { dataset } = document.documentElement;
  if (value === "auto") delete dataset.theme;
  else dataset.theme = value === "book" ? "dark" : value;
  if (value === "book") dataset.look = "book";
  else delete dataset.look;
}
apply();
appearance.subscribe(apply);

export const useAppearance = () => useStore(appearance);
export const setAppearance = (value: Appearance) => appearance.set(value);
