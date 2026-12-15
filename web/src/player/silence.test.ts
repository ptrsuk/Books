import { describe, expect, it } from "vitest";
import { audible, hear, LOUD, PATIENCE_MS, QUIET } from "./silence";

describe("skip silence", () => {
  const calm = { quietMs: 0, hurrying: false };
  it("hurries only once the quiet has lasted", () => {
    let state = hear(calm, 0, PATIENCE_MS - 100);
    expect(state.hurrying).toBe(false);
    state = hear(state, QUIET / 2, 100);
    expect(state.hurrying).toBe(true);
  });
  it("drops back the moment the voice returns", () => {
    expect(hear({ quietMs: 2000, hurrying: true }, LOUD, 50)).toEqual(calm);
  });
  it("holds its course between the two levels", () => {
    const hurried = { quietMs: 900, hurrying: true };
    expect(hear(hurried, (QUIET + LOUD) / 2, 50)).toBe(hurried);
    expect(hear(calm, (QUIET + LOUD) / 2, 50)).toBe(calm);
  });
  it("a short pause between words is left alone", () => {
    let state = hear(calm, 0, 200);
    state = hear(state, 0.2, 50);
    state = hear(state, 0, 200);
    expect(state.hurrying).toBe(false);
  });
  it("only listens to this site's files and kept copies", () => {
    const page = "https://books.example/app/";
    expect(audible("https://books.example/api/editions/1/tracks/0", page)).toBe(true);
    expect(audible("blob:https://books.example/1234", page)).toBe(true);
    expect(audible("https://nas.example:8080/api/editions/1/tracks/0", page)).toBe(false);
  });
});
