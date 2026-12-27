import { expect, test } from "vitest";
import { findName } from "./names";

test("a name is found where it stands, the longest and the nearest, and never inside another word", () => {
  const text = "Letos men saw Duke Leto. Leto smiled.";
  expect(findName(text, 14, ["Leto", "Duke Leto"])).toEqual({ at: 14, word: "Duke Leto" });
  expect(findName(text, 26, ["Leto"])).toEqual({ at: 25, word: "Leto" });
  expect(findName(text, 0, ["Leto"])).toEqual({ at: 19, word: "Leto" });
  expect(findName(text, 0, ["Paul", ""])).toBeNull();
});
