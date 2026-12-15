import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// `npm run dev` serves the app on its own port and forwards API calls to a
// Books server, so the page and the API share an origin as they do when the
// server serves the built app. Point it elsewhere with BOOKS_SERVER.
const server = process.env.BOOKS_SERVER ?? "http://localhost:8080";

export default defineConfig({
  // Relative asset paths, so the build works at the root of a domain and
  // under any BASE_URL sub-path without rebuilding.
  base: "./",
  plugins: [react()],
  build: { target: "es2022", sourcemap: true },
  server: {
    proxy: { "/api": { target: server, ws: true, changeOrigin: true } },
  },
  test: { environment: "jsdom", include: ["src/**/*.test.ts"] },
});
