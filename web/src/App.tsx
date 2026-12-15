import { lazy, Suspense, useEffect } from "react";
import "./appearance";
import { SignIn } from "./auth/SignIn";
import { Library } from "./library/Library";
import { Notes } from "./notes/Notes";
import { MiniPlayer } from "./player/MiniPlayer";
import { stopPlayer } from "./player/player";
import { useRoute } from "./router";
import { useSession } from "./session";
import { Settings } from "./settings/Settings";
import { Stats } from "./stats/Stats";
import { getSync, stopSync } from "./sync";
import { ShortcutHelp } from "./ui/shortcuts";
import { Toasts } from "./ui/toasts";

// The readers are the heavy part (Readium, PDF.js), so they load on first use.
const Reader = lazy(() => import("./reader/Reader"));
const Player = lazy(() => import("./player/Player"));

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
        <SignIn />
        <Toasts />
      </>
    );
  }

  const loading = (
    <div className="centered">
      <div className="spinner" role="progressbar" aria-label="Loading" />
    </div>
  );

  return (
    <>
      <div className="backdrop" />
      {route.name === "read" ? (
        <Suspense fallback={loading}>
          <Reader key={route.editionId} editionId={route.editionId} />
        </Suspense>
      ) : route.name === "listen" ? (
        <Suspense fallback={loading}>
          <Player editionId={route.editionId} />
        </Suspense>
      ) : route.name === "settings" ? (
        <Settings />
      ) : route.name === "stats" ? (
        <Stats />
      ) : route.name === "notes" ? (
        <Notes />
      ) : (
        <Library openWorkId={route.name === "work" ? route.workId : null} />
      )}
      {route.name !== "read" && route.name !== "listen" && <MiniPlayer />}
      <ShortcutHelp />
      <Toasts />
    </>
  );
}
