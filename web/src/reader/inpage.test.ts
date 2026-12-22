import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
// @ts-expect-error a plain script, shared with the one that builds the file
import { OUTPUT, fingerprint } from "../../scripts/inpage.mjs";

test("the app's copy of the in-page script is up to date (node scripts/make-inpage.mjs)", () => {
  expect(readFileSync(OUTPUT as string, "utf8")).toContain(`Sources: ${(fingerprint as () => string)()}`);
});
