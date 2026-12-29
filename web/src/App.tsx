import { lazy, useEffect } from "react";
import "./appearance";
import { SignIn } from "./auth/SignIn";
import { Library } from "./library/Library";
import { MiniPlayer } from "./player/MiniPlayer";
import { stopPlayer } from "./player/playback";
import { placeOf, useRoute } from "./router";
import { Nav } from "./ui/Nav";
import { Backdrop } from "./ui/Backdrop";
import { useSession } from "./session";
import { getSync, stopSync } from "./sync";
import { Screen } from "./ui/Screen";
import { ShortcutHelp } from "./ui/shortcuts";
import { Toasts } from "./ui/toasts";

// The readers are the heavy part (Readium, PDF.js), so they load on first use.
const Reader = lazy(() => import("./reader/Reader"));
const Player = lazy(() => import("./player/Player"));
// So do the screens most visits never open.
const Settings = lazy(() => import("./settings/Settings").then((module) => ({ default: module.Settings })));
const Stats = lazy(() => import("./stats/Stats").then((module) => ({ default: module.Stats })));
const Help = lazy(() => import("./help/Help").then((module) => ({ default: module.Help })));
const Notes = lazy(() => import("./notes/Notes").then((module) => ({ default: module.Notes })));

export function App() {
  const session = useSession();
  const route = useRoute();

  useEffect(() => {
    if (session) getSync();
    else {
      stopPlayer();
      stopSync();
    }
  }, [session]);

  if (!session) {
    return (
      <>
        <div className="backdrop" />
        <Screen>
          <SignIn />
        </Screen>
        <Screen kind="quiet">
          <Toasts />
        </Screen>
      </>
    );
  }

  // The reader and the player have the screen to themselves.
  const browsing = route.name !== "read" && route.name !== "listen";
  return (
    <div className="shell" data-nav={browsing}>
      <Backdrop route={route} />
      {browsing && <Nav route={route} />}
      {route.name === "read" ? (
        <Screen key={route.name}>
          <Reader key={route.editionId} editionId={route.editionId} />
        </Screen>
      ) : route.name === "listen" ? (
        <Screen key={route.name}>
          <Player editionId={route.editionId} />
        </Screen>
      ) : route.name === "settings" ? (
        <Screen key={route.name}>
          <Settings />
        </Screen>
      ) : route.name === "stats" ? (
        <Screen key={route.name}>
          <Stats />
        </Screen>
      ) : route.name === "notes" ? (
        <Screen key={route.name}>
          <Notes />
        </Screen>
      ) : route.name === "help" && route.guide === "https" ? (
        <Screen key={route.name}>
          <Help name="https" />
        </Screen>
      ) : (
        <Screen key="library">
          <Library place={placeOf(route)} openWorkId={route.name === "work" ? route.workId : null} />
        </Screen>
      )}
      <Screen kind="quiet">{browsing && <MiniPlayer />}</Screen>
      <Screen kind="quiet">
        <ShortcutHelp />
      </Screen>
      <Screen kind="quiet">
        <Toasts />
      </Screen>
    </div>
  );
}
