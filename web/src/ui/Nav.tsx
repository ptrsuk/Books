import { useEffect, useRef } from "react";
import { navigate, placeOf, type Route } from "../router";
import { GearIcon } from "./icons";
import { comeIn, sideSwipe } from "./sideSwipe";

const PLACES = [
  { name: "home", label: "Home", full: "Home" },
  { name: "library", label: "Library", full: "Library" },
  { name: "notes", label: "Notes", full: "Highlights and notes" },
  { name: "stats", label: "Stats", full: "Reading stats" },
] as const;

/** The places of the app, in words: along the top of a wide screen, along the foot of a phone. */
export function Nav({ route }: { route: Route }) {
  const here = route.name === "work" ? placeOf(route) : route.name === "help" ? "settings" : route.name;
  // Nothing is behind the words until something has gone up under them.
  useEffect(() => {
    const shell = document.documentElement;
    const look = () => (shell.dataset.scrolled = String((document.scrollingElement?.scrollTop ?? 0) > 6 || document.body.scrollTop > 6));
    look();
    document.addEventListener("scroll", look, { capture: true, passive: true });
    return () => document.removeEventListener("scroll", look, { capture: true });
  }, []);
  // From a book's own page a swipe goes nowhere: it lies over the others.
  const at = PLACES.findIndex((place) => place.name === route.name);
  const came = useRef<1 | -1 | 0>(0);
  useEffect(() => {
    const way = came.current;
    came.current = 0;
    if (way) comeIn(way);
    if (at < 0) return;
    return sideSwipe((towards) => {
      const next = PLACES[at + towards];
      if (!next) return;
      came.current = towards;
      navigate({ name: next.name });
    });
  }, [at]);
  return (
    <nav className="nav" aria-label="Main">
      {PLACES.map(({ name, label, full }) => (
        <button
          key={name}
          aria-label={full}
          aria-current={here === name ? "page" : undefined}
          onClick={() => {
            const to = PLACES.findIndex((place) => place.name === name);
            if (at >= 0 && to !== at) came.current = to > at ? 1 : -1;
            navigate({ name });
          }}
        >
          {label}
        </button>
      ))}
      <button className="nav-settings" aria-label="Settings" title="Settings" aria-current={here === "settings" ? "page" : undefined} onClick={() => navigate({ name: "settings" })}>
        <GearIcon />
      </button>
    </nav>
  );
}
