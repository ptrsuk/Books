import { bookReady, openTitle, showBars, signIn, test } from "./helpers";

// Temporary: prints what the reader's frames are doing after a chapter is picked.
test("probe: what happens after picking a chapter", async ({ page }, info) => {
  test.skip(!["firefox", "chromium"].includes(info.project.name), "only where it is being looked into");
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
        return `vis=${frame.style.visibility} op=${frame.style.opacity} disp=${getComputedStyle(frame).display} box=${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.width)}x${Math.round(box.height)} ${inside}`;
      }),
    );
    const foot = (await page.locator(".reader-foot").innerText().catch(() => "")).replace(/\s+/g, " ");
    console.log(`PROBE ${info.project.name} [${label}] foot="${foot}"\n    ${frames.join("\n    ")}`);
  };
  await state("opened");
  await showBars(page);
  await page.getByRole("button", { name: "Contents" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /Chapter 3\./ }).click();
  for (const wait of [300, 1000, 3000]) {
    await page.waitForTimeout(wait);
    await state(`after pick +${wait}`);
  }
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(1500);
  await state("after ArrowRight");
  const size = page.viewportSize()!;
  await page.mouse.click(size.width * 0.9, size.height / 2);
  await page.waitForTimeout(1500);
  await state("after tap right edge");
  console.log(`PROBE ${info.project.name} console:\n    ${lines.join("\n    ")}`);
});
