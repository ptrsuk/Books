import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installFonts } from "./reader/fonts";
import "./styles.css";
import "./reader/reader.css";
import "./player/player.css";

// Book titles use the bundled reading serif; the file is fetched when first shown.
installFonts();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Keeps the app itself for use with no connection. Browsers allow this only
// on HTTPS and localhost; elsewhere the app simply needs the server to load.
if (import.meta.env.PROD && "serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch((error) => console.warn("No offline app:", error));
  });
}
