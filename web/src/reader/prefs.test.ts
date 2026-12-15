import { beforeEach, describe, expect, it } from "vitest";
import { applyPreset, DEFAULT_PREFS, FONTS, matchesPreset, PRESETS, readerPrefs, resolveTheme, typographyOf, updatePrefs } from "./prefs";

const named = (name: string) => PRESETS.find((preset) => preset.name === name)!;

beforeEach(() => readerPrefs.set({ ...DEFAULT_PREFS }));

describe("presets", () => {
  it("are the four the iPhone and iPad app has, with its figures", () => {
    expect(PRESETS.map((preset) => preset.name)).toEqual(["Book's own", "Comfortable", "Compact", "Large print"]);
    expect(named("Comfortable").typography).toMatchObject({ font: "literata", fontSize: 1.1, lineHeight: 1.6, textAlign: "start" });
    expect(named("Compact").typography).toMatchObject({ font: "georgia", fontSize: 0.9, lineHeight: 1.3, textAlign: "justify" });
    expect(named("Large print").typography).toMatchObject({ font: "seravek", fontSize: 1.5, lineHeight: 1.7 });
  });

  it("use fonts the reader has", () => {
    for (const preset of PRESETS) expect(FONTS.some((font) => font.key === preset.typography.font)).toBe(true);
  });

  it("change the text and leave the theme, scrolling and columns alone", () => {
    updatePrefs({ theme: "sepia", scroll: true, columns: 2, pdfZoom: 1.5 });
    applyPreset(named("Comfortable"));
    const now = readerPrefs.get();
    expect(now).toMatchObject({ theme: "sepia", scroll: true, columns: 2, pdfZoom: 1.5, font: "literata", margins: 28 });
    expect(matchesPreset(now, named("Comfortable"))).toBe(true);
    expect(matchesPreset(now, named("Book's own"))).toBe(false);
  });

  it("no longer match once a setting is changed by hand", () => {
    applyPreset(named("Compact"));
    updatePrefs({ lineHeight: 1.5 });
    expect(PRESETS.some((preset) => matchesPreset(readerPrefs.get(), preset))).toBe(false);
  });

  it("start from the book's own style", () => {
    expect(matchesPreset(DEFAULT_PREFS, named("Book's own"))).toBe(true);
    expect(typographyOf(DEFAULT_PREFS)).not.toHaveProperty("theme");
  });
});

describe("themes", () => {
  it("include the app's green page", () => {
    expect(resolveTheme("green", true)).toMatchObject({ background: "#cfe8d2", dark: false });
  });
});
