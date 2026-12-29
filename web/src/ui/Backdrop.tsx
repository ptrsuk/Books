import type { CSSProperties } from "react";
import { useCoverLight } from "../library/bookColours";
import { useBookLook } from "../look";
import { placeOf, type Route } from "../router";
import { getApi } from "../session";

/** What the screens stand on: the cover of the book in hand, out of focus, in its own colours. */
export function Backdrop({ route }: { route: Route }) {
  const work = useBookLook(route);
  const light = useCoverLight(work);
  const cover = work && getApi().coverUrl(work, true);
  // The readers and the player fill the screen themselves.
  const shown = route.name !== "read" && route.name !== "listen";
  return (
    <div className="backdrop" data-home={placeOf(route) === "home" && (route.name === "home" || route.name === "work")}>
      {cover && shown && <div className="backdrop-cover" style={{ backgroundImage: `url("${cover}")`, "--dim": Math.min(1, 0.5 / (light || 0.5)) } as CSSProperties} />}
    </div>
  );
}
