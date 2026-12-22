import { defineConfig, devices } from "@playwright/test";
import { resolve } from "node:path";

// Browser tests: the built web reader, served by a real Books server over a
// small made-up library, driven in each browser engine. See e2e/README.md.

const port = Number(process.env.E2E_PORT ?? 8097);
const tmp = resolve("e2e/.tmp");
// A run on a port of its own keeps its own server data too, so that parts of the tests can run at the same time.
const config = resolve(tmp, process.env.E2E_PORT ? `config-${port}` : "config");
const server = process.env.BOOKS_SERVER_BIN ?? resolve("../server/target/debug/books-server");

export default defineConfig({
  testDir: "e2e",
  testMatch: "*.e2e.ts",
  globalSetup: "./e2e/global-setup.ts",
  // One server for everything, so the tests run one at a time.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["github"], ["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: `http://localhost:${port}/`,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
    { name: "phone-chromium", use: { ...devices["Pixel 7"] } },
    { name: "phone-webkit", use: { ...devices["iPhone 15"] } },
    { name: "tablet-webkit", use: { ...devices["iPad Pro 11"] } },
  ],
  webServer: {
    command: `"${server}"`,
    url: `http://localhost:${port}/api/info`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      PORT: String(port),
      // Parts run at the same time each need a copy: some tests add books.
      LIBRARY_DIRS: process.env.E2E_LIBRARY ?? resolve(tmp, "library"),
      CONFIG_DIR: config,
      ADMIN_USER: "reader",
      ADMIN_PASSWORD: "correct-horse",
      WEB_DIR: resolve("dist"),
      // For the test that adds a book from the browser.
      UPLOADS_ENABLED: "true",
      // For the Settings test of the addresses e-readers use.
      OPDS_ENABLED: "true",
      KOSYNC_ENABLED: "true",
      ...(process.env.PDFIUM_LIB_PATH ? { PDFIUM_LIB_PATH: process.env.PDFIUM_LIB_PATH } : {}),
    },
  },
});
