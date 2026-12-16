import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

// Every screen is run through axe (WCAG 2 A and AA: names, roles, contrast)
// in the light and the dark look. Book pages themselves are the publisher's
// and are left out; the bars and panels around them are checked.

export async function check(page: Page, screen: string) {
  // A panel still fading in would be measured at half its contrast.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => null))));
  // Nothing may push the page wider than the screen: on a phone that shrinks everything.
  const [wide, screenWidth] = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
  expect(wide, `${screen} is wider than the screen`).toBeLessThanOrEqual(screenWidth);
  // iOS Safari zooms in on a field with text under 16px and stays zoomed.
  const small = await page.evaluate(() =>
    matchMedia("(pointer: coarse)").matches
      ? [...document.querySelectorAll("input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), select, textarea")]
          .filter((field) => parseFloat(getComputedStyle(field).fontSize) < 16)
          .map((field) => field.getAttribute("aria-label") ?? field.getAttribute("placeholder") ?? field.tagName)
      : [],
  );
  expect(small, `${screen} has fields under 16px on a touch screen`).toEqual([]);
  const found = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .exclude(".reader iframe")
    .exclude(".textLayer")
    .analyze();
  const faults = found.violations.flatMap((fault) =>
    fault.nodes.map((node) => `${fault.id}: ${node.target.join(" ")}\n    ${node.failureSummary?.split("\n").slice(1, 3).join(" ").trim().slice(0, 260)}`),
  );
  expect(faults, `${screen}:\n  ${faults.join("\n  ")}`).toEqual([]);
}

/**
 * A panel that is open holds the keyboard: Tab goes round its own controls
 * and never out to the page behind, which a screen reader would then read.
 */
export async function keepsFocus(page: Page, panel: Locator, what: string) {
  const stops = new Set<string>();
  for (let press = 0; press < 14; press += 1) {
    await page.keyboard.press("Tab");
    const inside = await panel.evaluate((node) => {
      const at = document.activeElement;
      if (!at || !node.contains(at)) return null;
      return at.getAttribute("aria-label") || at.textContent?.trim().slice(0, 40) || at.tagName;
    });
    expect(inside, `Tab left ${what}`).not.toBeNull();
    stops.add(inside!);
  }
  expect(stops.size, `${what} has controls to reach`).toBeGreaterThan(1);
}
