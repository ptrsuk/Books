import { bookReady, openTitle, showBars, signIn, test } from "./helpers";

// Temporary: prints what the reader's frames are doing after a chapter is picked.
test("probe: what happens after picking a chapter", async ({ page }, info) => {
  test.skip(!["firefox"].includes(info.project.name), "only where it is being looked into");
  const lines: string[] = [];
  page.on("console", (message) => {
    if (!/sandbox attribute|Layout was forced/.test(message.text())) lines.push(`${message.type()}: ${message.text().slice(0, 300)}`);
  });
  await signIn(page);
  await openTitle(page, "The River Book", "Read");
  await bookReady(page);
  const state = async (label: string) => {
    const frames = await page.evaluate(() =>
      [...document.querySelectorAll("iframe")].map((frame) => {
        const box = frame.getBoundingClientRect();
        let inside = "?";
        try {
          const doc = frame.contentDocument!;
          const win = frame.contentWindow!;
          let inner = "threw";
          try {
            inner = String(win.innerWidth);
          } catch (error) {
            inner = `threw ${String(error).slice(0, 40)}`;
          }
          inside = `ready=${doc.readyState} h1=${doc.querySelector("h1")?.textContent?.slice(0, 22)} scrollW=${doc.documentElement.scrollWidth} scrollL=${doc.scrollingElement?.scrollLeft} innerW=${inner}`;
        } catch (error) {
          inside = `no access ${String(error).slice(0, 40)}`;
        }
        return `vis=${frame.style.visibility} src=${frame.src.slice(-6)} op=${frame.style.opacity} disp=${getComputedStyle(frame).display} box=${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.width)}x${Math.round(box.height)} ${inside}`;
      }),
    );
    const foot = (await page.locator(".reader-foot").innerText().catch(() => "")).replace(/\s+/g, " ");
    console.log(`PROBE ${info.project.name} [${label}] foot="${foot}"\n    ${frames.join("\n    ")}`);
  };
  await state("opened");
  await page.waitForTimeout(3000);
  await state("opened +3000");
  // Walk forward across the end of chapter 1 with the keyboard.
  for (let turn = 1; turn <= 10; turn += 1) {
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(700);
    if (turn >= 7) await state(`ArrowRight x${turn}`);
  }
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Chapter 5\./ }).click();
  for (const wait of [500, 3000]) {
    await page.waitForTimeout(wait);
    await state(`after picking chapter 5 +${wait}`);
  }
  await showBars(page);
  await page.getByRole("button", { name: "Next page" }).click();
  await page.waitForTimeout(1500);
  await state("after the Next page button");
  console.log(`PROBE ${info.project.name} console:\n    ${lines.join("\n    ")}`);
});
