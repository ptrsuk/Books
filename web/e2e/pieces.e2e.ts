import { expect } from "@playwright/test";
import { openSheet, signIn, test } from "./helpers";

// An audiobook in one file can be bigger than a phone's memory, so a large
// kept file is stored in pieces and played through the service worker a
// stretch at a time. Here the pieces are made tiny so a small file has many.

const seconds = (clock: string | null) => {
  const [minutes, rest] = (clock ?? "0:00").split(":");
  return Number(minutes) * 60 + Number(rest);
};

test("an audiobook kept in pieces plays and seeks with the server out of reach", async ({ page, context }) => {
  const PIECE = 4096;
  await signIn(page);
  await page.evaluate((size) => localStorage.setItem("books.offline.pieceBytes", String(size)), PIECE);
  // The service worker answers for the page from its next load on.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);

  await openSheet(page, "Night Crossing");
  const sheet = page.getByRole("dialog", { name: "Night Crossing" });
  const kept = sheet.getByRole("button", { name: "Downloaded. Remove from this device" });
  if (await kept.count()) await kept.click();
  await sheet.getByRole("button", { name: /Download to this device/ }).click();
  await expect(kept).toBeVisible({ timeout: 30_000 });

  // It is stored as pieces, and what the service worker hands out is byte for byte what the server holds.
  const found = await page.evaluate(async (piece) => {
    const name = (await indexedDB.databases()).map((each) => each.name ?? "").find((each) => each.startsWith("books-offline:"))!;
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open(name);
      open.onsuccess = () => resolve(open.result);
    });
    const keys = await new Promise<string[]>((resolve) => {
      const all = db.transaction("files").objectStore("files").getAllKeys();
      all.onsuccess = () => resolve(all.result as string[]);
    });
    db.close();
    const first = keys.find((key) => key.includes("#"))!;
    const [edition, rest] = first.split("/");
    const part = rest!.split("#")[0];
    const address = `kept/${encodeURIComponent(name)}/${edition}/${part}`;
    const token = JSON.parse(Object.values(localStorage).find((value) => value.includes('"token"'))!).session.token as string;
    const hex = async (response: Response) => [...new Uint8Array(await response.arrayBuffer())].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    // A stretch that starts in one piece and ends two pieces on.
    const range = `bytes=${piece - 10}-${piece * 2 + 10}`;
    const mine = await fetch(address, { headers: { Range: range } });
    const theirs = await fetch(`api/editions/${edition}/tracks/${part}`, { headers: { Range: range, Authorization: `Bearer ${token}` } });
    const whole = await fetch(address);
    const last = await fetch(address, { headers: { Range: "bytes=-7" } });
    return {
      pieces: keys.filter((key) => key.includes("#")).length,
      status: mine.status,
      contentRange: mine.headers.get("Content-Range"),
      theirRange: theirs.headers.get("Content-Range"),
      same: (await hex(mine)) === (await hex(theirs)),
      wholeStatus: whole.status,
      wholeLength: (await whole.arrayBuffer()).byteLength,
      lastLength: (await last.arrayBuffer()).byteLength,
      beyond: (await fetch(address, { headers: { Range: "bytes=99999999-" } })).status,
      unknown: (await fetch(`kept/${encodeURIComponent(name)}/nothing/0`)).status,
    };
  }, PIECE);
  expect(found.pieces).toBeGreaterThan(3);
  expect(found.status).toBe(206);
  expect(found.contentRange).toBe(found.theirRange);
  expect(found.same).toBe(true);
  expect(found.wholeStatus).toBe(200);
  expect(found.wholeLength).toBe(Number(found.contentRange!.split("/")[1]));
  expect(found.lastLength).toBe(7);
  expect(found.beyond).toBe(416);
  expect(found.unknown).toBe(404);

  // With the server gone, it plays from the kept pieces, and a jump to another chapter plays too.
  const asked: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/kept/")) asked.push(request.url());
  });
  await context.route("**/api/**", (route) => route.abort("internetdisconnected"));
  await sheet.getByRole("button", { name: /^(Listen|Resume)$/ }).click();
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  const clock = page.locator(".times span").first();
  const play = async () => {
    const start = seconds(await clock.textContent());
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(async () => seconds(await clock.textContent()), { timeout: 20_000 }).toBeGreaterThan(start + 1);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
  };
  await play();
  const next = page.getByRole("button", { name: "Next chapter" });
  if (await next.isEnabled()) await next.click();
  else await page.getByRole("button", { name: "Previous chapter" }).click();
  await play();
  if (test.info().project.name.includes("chromium")) expect(asked.length).toBeGreaterThan(0);
  await context.unroute("**/api/**");

  // Leave nothing behind for the next test.
  await page.goto("/#/library");
  await openSheet(page, "Night Crossing");
  await kept.click();
  await expect(sheet.getByRole("button", { name: /Download to this device/ })).toBeVisible();
  await page.evaluate(() => localStorage.removeItem("books.offline.pieceBytes"));
});

test("when the kept pieces cannot be played, the audiobook plays from the server instead", async ({ page }) => {
  await signIn(page);
  await page.evaluate(() => localStorage.setItem("books.offline.pieceBytes", "4096"));
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true);
  await openSheet(page, "Night Crossing");
  const sheet = page.getByRole("dialog", { name: "Night Crossing" });
  const kept = sheet.getByRole("button", { name: "Downloaded. Remove from this device" });
  if (await kept.count()) await kept.click();
  await sheet.getByRole("button", { name: /Download to this device/ }).click();
  await expect(kept).toBeVisible({ timeout: 30_000 });

  // The browser clears part of what was kept, as Safari does after a week away.
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).map((each) => each.name ?? "").find((each) => each.startsWith("books-offline:"))!;
    const db = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open(name);
      open.onsuccess = () => resolve(open.result);
    });
    const write = db.transaction("files", "readwrite");
    const files = write.objectStore("files");
    const keys = await new Promise<string[]>((resolve) => {
      const all = files.getAllKeys();
      all.onsuccess = () => resolve(all.result as string[]);
    });
    for (const key of keys.filter((each) => each.includes("#"))) files.delete(key);
    await new Promise((resolve) => (write.oncomplete = resolve));
    db.close();
  });

  await sheet.getByRole("button", { name: /^(Listen|Resume)$/ }).click();
  await expect(page.locator(".player-panel")).toBeVisible({ timeout: 30_000 });
  const clock = page.locator(".times span").first();
  const start = seconds(await clock.textContent());
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => seconds(await clock.textContent()), { timeout: 20_000 }).toBeGreaterThan(start + 1);
  await page.getByRole("button", { name: "Pause", exact: true }).click();

  // And the book no longer claims to be on this device.
  await page.goto("/#/library");
  await openSheet(page, "Night Crossing");
  await expect(sheet.getByRole("button", { name: /Download to this device/ })).toBeVisible();
  await page.evaluate(() => localStorage.removeItem("books.offline.pieceBytes"));
});
