import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

// `npm run dev` serves the app on its own port and forwards API calls to a
// Books server, so the page and the API share an origin as they do when the
// server serves the built app. Point it elsewhere with BOOKS_SERVER.
const server = process.env.BOOKS_SERVER ?? "http://localhost:8080";

/**
 * Writes `precache.json`: every file of the build, for the service worker to
 * keep so the app opens with no connection.
 */
function precacheList(): Plugin {
  return {
    name: "books-precache-list",
    apply: "build",
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter((file) => !file.endsWith(".map") && file !== "index.html");
      this.emitFile({
        type: "asset",
        fileName: "precache.json",
        source: JSON.stringify([...files, "icon.svg", "manifest.webmanifest", "icons/icon-192.png", "icons/apple-touch-icon.png"].sort()),
      });
    },
  };
}

export default defineConfig({
  // Relative asset paths, so the build works at the root of a domain and
  // under any BASE_URL sub-path without rebuilding.
  base: "./",
  plugins: [react(), precacheList()],
  build: { target: "es2022", sourcemap: true },
  server: {
    proxy: { "/api": { target: server, ws: true, changeOrigin: true } },
    // The guides shown in the reader are the files in ../docs.
    fs: { allow: [".."] },
  },
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"] },
});
