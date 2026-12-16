import { Store, useStore } from "./store";

// Routes live in the URL fragment (#/read/<id>), so the app works from any
// path the server puts it on and a reload never asks the server for a page
// it does not have.

export type Route =
  | { name: "library" }
  | { name: "work"; workId: string }
  | { name: "read"; editionId: string }
  | { name: "listen"; editionId: string }
  | { name: "settings" }
  | { name: "stats" }
  | { name: "notes" }
  | { name: "help"; guide: string };

export function parseRoute(hash: string): Route {
  const [first, second] = hash.replace(/^#\/?/, "").split("/");
  if (first === "work" && second) return { name: "work", workId: second };
  if (first === "read" && second) return { name: "read", editionId: second };
  if (first === "listen" && second) return { name: "listen", editionId: second };
  if (first === "settings") return { name: "settings" };
  if (first === "stats") return { name: "stats" };
  if (first === "notes") return { name: "notes" };
  if (first === "help" && second) return { name: "help", guide: second };
  return { name: "library" };
}

export function routeHash(route: Route): string {
  switch (route.name) {
    case "work":
      return `#/work/${route.workId}`;
    case "read":
      return `#/read/${route.editionId}`;
    case "listen":
      return `#/listen/${route.editionId}`;
    case "settings":
      return "#/settings";
    case "stats":
      return "#/stats";
    case "notes":
      return "#/notes";
    case "help":
      return `#/help/${route.guide}`;
    default:
      return "#/";
  }
}

const route = new Store<Route>(parseRoute(window.location.hash));
/** The screen shown before this one, while it is still one step back in history. */
let previous: Route | null = null;

window.addEventListener("hashchange", () => {
  previous = route.get();
  route.set(parseRoute(window.location.hash));
});

export const useRoute = () => useStore(route);

export function navigate(to: Route, options: { replace?: boolean } = {}) {
  const hash = routeHash(to);
  if (options.replace) {
    window.history.replaceState(null, "", hash);
    route.set(parseRoute(hash));
  } else {
    window.location.hash = hash;
  }
}

/**
 * Leaves a reader, the player or settings for the library. Steps back in
 * history when the library is what is there, so the browser's own back
 * button keeps working as expected; otherwise goes to the library.
 */
export function goBack() {
  if (previous && (previous.name === "library" || previous.name === "work")) {
    previous = null;
    window.history.back();
  } else {
    navigate({ name: "library" }, { replace: true });
  }
}
