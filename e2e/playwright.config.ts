import { defineConfig } from "@playwright/test";

// One server, one library and one story told in order: the tests share
// state on purpose, because the point is that every client sees the same.
export default defineConfig({
  testDir: "tests",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  globalSetup: "./lib/start.ts",
  use: {
    viewport: { width: 1100, height: 800 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
