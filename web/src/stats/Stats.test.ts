import { describe, expect, it } from "vitest";
import { formatTime } from "./index";
import { byWeek, fillDays, scaleTop } from "./Stats";

describe("reading stats", () => {
  it("fills the quiet days in, oldest first, ending today", () => {
    const days = fillDays([{ day: "2026-12-14", read_ms: 5, listen_ms: 0 }], "2026-12-15", 4);
    expect(days.map((day) => day.day)).toEqual(["2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15"]);
    expect(days.map((day) => day.read_ms)).toEqual([0, 0, 5, 0]);
  });

  it("crosses a month and a change of clocks without losing a day", () => {
    const days = fillDays([], "2026-04-02", 10).map((day) => day.day);
    expect(days[0]).toBe("2026-03-24");
    expect(new Set(days).size).toBe(10);
  });

  it("adds a year up by weeks, the newest week whole", () => {
    const days = fillDays([], "2026-12-15", 365).map((day) => ({ ...day, read_ms: 1 }));
    const weeks = byWeek(days);
    expect(weeks).toHaveLength(53);
    expect(weeks[0]!.read_ms).toBe(1);
    expect(weeks.at(-1)).toMatchObject({ day: "2026-12-09", read_ms: 7 });
    expect(weeks.reduce((sum, week) => sum + week.read_ms, 0)).toBe(365);
  });

  it("picks a round top for the scale", () => {
    expect(scaleTop(7 * 60_000)).toBe(10 * 60_000);
    expect(scaleTop(61 * 60_000)).toBe(90 * 60_000);
    expect(scaleTop(60 * 60_000)).toBe(60 * 60_000);
  });

  it("says lengths of time plainly", () => {
    expect(formatTime(0)).toBe("0 min");
    expect(formatTime(20_000)).toBe("under a minute");
    expect(formatTime(25 * 60_000)).toBe("25 min");
    expect(formatTime(185 * 60_000)).toBe("3 h 05 min");
  });
});
