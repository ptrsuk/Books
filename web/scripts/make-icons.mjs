// Draws the app's PNG icons from public/icon.svg, for home screens that do
// not take an SVG. Run by hand when the icon changes: node scripts/make-icons.mjs
// (needs the browser that the end-to-end tests use).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const svg = readFileSync(new URL("../public/icon.svg", import.meta.url), "utf8");
// The same drawing on a square that fills the picture: phones cut their own
// shape out of it (a "maskable" icon, and Apple's).
const full = svg.replace(' clip-path="url(#corners)"', "");

const icons = [
  { file: "icon-192.png", size: 192, source: svg },
  { file: "icon-512.png", size: 512, source: svg },
  { file: "maskable-512.png", size: 512, source: full },
  { file: "apple-touch-icon.png", size: 180, source: full },
  // The iPhone, iPad and Mac app's icon: Apple cuts the corners itself and wants no see-through parts.
  { file: "../../../app/Books/Assets.xcassets/AppIcon.appiconset/icon-1024.png", size: 1024, source: full },
  // On the app's welcome screen.
  { file: "../../../app/BooksKit/Sources/BooksUI/Pictures/icon.png", size: 384, source: svg },
  { file: "../../../app/BooksWatch/Assets.xcassets/AppIcon.appiconset/icon-1024.png", size: 1024, source: full },
];

const browser = await chromium.launch();
for (const icon of icons) {
  const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size } });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${icon.size}px;height:${icon.size}px}</style>${icon.source}`,
  );
  await page.screenshot({
    path: fileURLToPath(new URL(`../public/icons/${icon.file}`, import.meta.url)),
    omitBackground: true,
  });
  await page.close();
  console.log(icon.file);
}
await browser.close();
