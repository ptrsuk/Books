import { describe, expect, it } from "vitest";
import { bundledFamily } from "./fonts";
import { FONTS } from "./prefs";

describe("bundled fonts", () => {
  it("knows which font choices ship with the app", () => {
    const bundled = FONTS.filter((font) => bundledFamily(font.stack)).map((font) => font.key);
    expect(bundled).toEqual(["literata", "hyperlegible", "dyslexic"]);
    expect(bundledFamily('"Atkinson Hyperlegible", Verdana')).toBe("Atkinson Hyperlegible");
    expect(bundledFamily("Georgia, serif")).toBeNull();
    expect(bundledFamily(null)).toBeNull();
  });
});
