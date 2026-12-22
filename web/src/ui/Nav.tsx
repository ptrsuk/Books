import { navigate, type Route } from "../router";
import { ChartIcon, GearIcon, NoteIcon, ShelfIcon } from "./icons";

const PLACES = [
  { name: "library", label: "Library", full: "Library", Icon: ShelfIcon },
  { name: "notes", label: "Notes", full: "Highlights and notes", Icon: NoteIcon },
  { name: "stats", label: "Stats", full: "Reading stats", Icon: ChartIcon },
  { name: "settings", label: "Settings", full: "Settings", Icon: GearIcon },
] as const;

/** The four places of the app: a bar along the foot of a phone, a rail down the side of anything wider. */
export function Nav({ route }: { route: Route }) {
  const here = route.name === "work" ? "library" : route.name === "help" ? "settings" : route.name;
  return (
    <nav className="nav glass" aria-label="Main">
      <img className="nav-mark" src="./icon.svg" alt="" />
      {PLACES.map(({ name, label, full, Icon }) => (
        <button key={name} aria-label={full} title={full} aria-current={here === name ? "page" : undefined} onClick={() => navigate({ name })}>
          <Icon />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}
