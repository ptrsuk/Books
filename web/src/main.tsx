import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Screen } from "./ui/Screen";
import { installFonts } from "./reader/fonts";
import "./styles.css";
import "./reader/reader.css";
import "./player/player.css";
import "./spotlight.css";

// Titles use a bundled font; the file is fetched when first shown.
installFonts();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* The last line of defence: each screen has its own inside. */}
    <Screen>
      <App />
    </Screen>
  </StrictMode>,
);

// A promise nobody was waiting for failed. Every call that can fail is meant
// to handle it where it is made; this is the net under them, so that a slip
// is recorded with enough to find it rather than vanishing.
window.addEventListener("unhandledrejection", (event) => {
  // Giving up on purpose (leaving a screen mid-request) is not a fault.
  if (event.reason instanceof DOMException && event.reason.name === "AbortError") return event.preventDefault();
  console.error("Unhandled:", event.reason);
});

// Keeps the app itself for use with no connection. Browsers allow this only
// on HTTPS and localhost; elsewhere the app simply needs the server to load.
if (import.meta.env.PROD && "serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((error) => console.warn("No offline app:", error));
  });
}
