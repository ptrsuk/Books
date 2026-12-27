import { useEffect, useMemo, useState } from "react";
import type { DayTime, Goals, ReadingStats } from "../api/types";
import { goBack, navigate } from "../router";
import { getApi } from "../session";
import { getSync } from "../sync";
import { BackIcon } from "../ui/icons";
import { showToast } from "../ui/toasts";
import { localDay } from "./clock";
import { formatTime } from "./index";
import "./stats.css";

const DAY_MS = 86_400_000;
const RANGES = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 365, label: "Year" },
] as const;

/** Noon on a day like 2026-12-15, in local time: safe to add whole days to. */
const noonOf = (day: string) => {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!, 12).getTime();
};
const dayName = (day: string, long = false) =>
  new Date(noonOf(day)).toLocaleDateString(undefined, long ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" });

/** Every day of the range, the quiet ones included, oldest first. */
export function fillDays(days: DayTime[], today: string, count: number): DayTime[] {
  const known = new Map(days.map((day) => [day.day, day]));
  const end = noonOf(today);
  return Array.from({ length: count }, (_, index) => {
    const day = localDay(end - (count - 1 - index) * DAY_MS);
    return known.get(day) ?? { day, read_ms: 0, listen_ms: 0 };
  });
}

/** A year is drawn as weeks, or the bars would be hairlines. */
export function byWeek(days: DayTime[]): DayTime[] {
  const weeks: DayTime[] = [];
  for (let start = days.length % 7 || 7, from = 0; from < days.length; from = start, start += 7) {
    const part = days.slice(from, start);
    weeks.push({
      day: part[0]!.day,
      read_ms: part.reduce((sum, day) => sum + day.read_ms, 0),
      listen_ms: part.reduce((sum, day) => sum + day.listen_ms, 0),
    });
  }
  return weeks;
}

export function Stats() {
  const [range, setRange] = useState<number>(30);
  const [stats, setStats] = useState<ReadingStats | null>(null);
  const [asked, setAsked] = useState(0);
  const [failed, setFailed] = useState(false);
  const today = localDay(Date.now());

  useEffect(() => {
    let alive = true;
    setFailed(false);
    const from = localDay(noonOf(today) - (range - 1) * DAY_MS);
    // Send the time read on this device first, so the figures include it.
    getSync()
      .push()
      .then(() => getApi().stats(from, today))
      .then(
        (found) => alive && setStats(found),
        () => alive && setFailed(true),
      );
    return () => {
      alive = false;
    };
  }, [range, today, asked]);

  const bars = useMemo(() => {
    if (!stats) return [];
    const days = fillDays(stats.days, today, range);
    return range > 60 ? byWeek(days) : days;
  }, [stats, today, range]);
  const weekly = range > 60;

  return (
    <>
      <header className="topbar glass" style={{ paddingLeft: 8 }}>
        <button className="icon-button" aria-label="Back to the library" onClick={goBack}>
          <BackIcon />
        </button>
        <h1>Reading stats</h1>
      </header>
      <main className="page">
        <div className="settings stats">
          <div className="segmented" role="group" aria-label="Period">
            {RANGES.map((each) => (
              <button key={each.days} aria-pressed={range === each.days} onClick={() => setRange(each.days)}>
                {each.label}
              </button>
            ))}
          </div>
          {failed ? (
            <section className="card">
              <div className="row">
                <div className="label">
                  The stats could not be loaded
                  <small>They are worked out by the server, which cannot be reached or is an older version.</small>
                </div>
              </div>
            </section>
          ) : !stats ? (
            <div className="spinner" role="progressbar" aria-label="Loading the stats" />
          ) : (
            <>
              <section className="stat-tiles" aria-label="Totals">
                <Tile label="Reading" value={formatTime(stats.total.read_ms)} />
                <Tile label="Listening" value={formatTime(stats.total.listen_ms)} />
                <Tile label="Days with a book" value={String(stats.total.days)} />
                <Tile
                  label="Days in a row"
                  value={String(stats.streak.current)}
                  detail={stats.streak.longest > stats.streak.current ? `Longest ${stats.streak.longest}` : undefined}
                />
              </section>

              {stats.goals && (
                <GoalCard
                  goals={stats.goals}
                  onChange={(goals) => {
                    setStats({ ...stats, goals });
                    getApi()
                      .setGoals({ minutes_a_day: goals.minutes_a_day, books_a_year: goals.books_a_year })
                      // How many days meet a new goal is for the server to say.
                      .then(() => setAsked((n) => n + 1))
                      .catch(() => {
                        setStats(stats);
                        showToast({ title: "The goal was not saved", detail: "The server cannot be reached." });
                      });
                  }}
                />
              )}

              <section className="card">
                <h3>{weekly ? "Time by week" : "Time by day"}</h3>
                {stats.days.length === 0 ? (
                  <div className="row">
                    <div className="label">
                      Nothing yet in this period
                      <small>Time is counted while a book is open and in use, or an audiobook is playing.</small>
                    </div>
                  </div>
                ) : (
                  <Chart bars={bars} weekly={weekly} />
                )}
              </section>

              {stats.books.length > 0 && (
                <section className="card">
                  <h3>Books</h3>
                  {stats.books.map((book, index) => (
                    <div className="row" key={book.work_id ?? `gone-${index}`}>
                      <div className="label">
                        {book.work_id ? (
                          <button className="link" onClick={() => navigate({ name: "work", workId: book.work_id! })}>
                            {book.title}
                          </button>
                        ) : (
                          "Books no longer in the library"
                        )}
                        <small>
                          {[
                            book.read_ms > 0 && `Read ${formatTime(book.read_ms)}`,
                            book.listen_ms > 0 && `Listened ${formatTime(book.listen_ms)}`,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </small>
                      </div>
                      <div className="stat-total">{formatTime(book.read_ms + book.listen_ms)}</div>
                    </div>
                  ))}
                </section>
              )}
            </>
          )}
        </div>
      </main>
    </>
  );
}

const MINUTES = [5, 10, 15, 20, 30, 45, 60, 90, 120];
const BOOKS = [3, 6, 10, 12, 20, 25, 30, 40, 52, 75, 100];

/** How far along a goal is, in words a person would use. */
export function goalLine(goals: Goals): { day: string; year: string } {
  const minutes = Math.floor(goals.today_ms / 60_000);
  const left = (goals.minutes_a_day ?? 0) - minutes;
  const run = goals.days_met > 1 ? ` ${goals.days_met} days in a row.` : "";
  const books = goals.books_this_year;
  const toGo = (goals.books_a_year ?? 0) - books;
  return {
    day: goals.minutes_a_day === null ? "No goal" : left > 0 ? `${minutes} of ${goals.minutes_a_day} minutes today.${run}` : `Done for today.${run}`,
    year:
      goals.books_a_year === null
        ? `${books} finished this year`
        : toGo > 0
          ? `${books} of ${goals.books_a_year} books this year`
          : `Reached: ${books} books this year`,
  };
}

function GoalCard({ goals, onChange }: { goals: Goals; onChange: (goals: Goals) => void }) {
  const line = goalLine(goals);
  const pick = (label: string, value: number | null, choices: number[], unit: string, change: (value: number | null) => void) => (
    <select aria-label={label} value={value ?? ""} onChange={(event) => change(event.target.value ? Number(event.target.value) : null)}>
      <option value="">No goal</option>
      {[...new Set([...choices, ...(value ? [value] : [])])]
        .sort((a, b) => a - b)
        .map((each) => (
          <option key={each} value={each}>
            {each} {unit}
          </option>
        ))}
    </select>
  );
  return (
    <section className="card">
      <h3>Goals</h3>
      <div className="row">
        <Ring part={goals.minutes_a_day ? goals.today_ms / 60_000 / goals.minutes_a_day : 0} />
        <div className="label">
          Each day
          <small>{line.day}</small>
        </div>
        {pick("Daily goal", goals.minutes_a_day, MINUTES, "minutes", (minutes_a_day) => onChange({ ...goals, minutes_a_day }))}
      </div>
      <div className="row">
        <Ring part={goals.books_a_year ? goals.books_this_year / goals.books_a_year : 0} />
        <div className="label">
          This year
          <small>{line.year}</small>
        </div>
        {pick("Yearly goal", goals.books_a_year, BOOKS, "books", (books_a_year) => onChange({ ...goals, books_a_year }))}
      </div>
    </section>
  );
}

function Ring({ part }: { part: number }) {
  const round = 2 * Math.PI * 15;
  return (
    <svg className="goal-ring" viewBox="0 0 36 36" width="36" height="36" aria-hidden="true">
      <circle cx="18" cy="18" r="15" />
      {part > 0 && <circle className="done" cx="18" cy="18" r="15" strokeDasharray={`${Math.min(1, part) * round} ${round}`} transform="rotate(-90 18 18)" />}
    </svg>
  );
}

function Tile({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="stat-tile card">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {detail && <div className="stat-detail">{detail}</div>}
    </div>
  );
}

/** A round figure at or above the tallest bar, for the top of the scale. */
export function scaleTop(ms: number): number {
  const steps = [10, 15, 30, 60, 90, 120, 180, 240, 360, 480, 720, 1440, 2880, 5760, 10080];
  const minutes = ms / 60_000;
  return (steps.find((step) => step >= minutes) ?? Math.ceil(minutes / 1440) * 1440) * 60_000;
}

function Chart({ bars, weekly }: { bars: DayTime[]; weekly: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const top = scaleTop(Math.max(...bars.map((bar) => bar.read_ms + bar.listen_ms)));
  const name = (bar: DayTime) => (weekly ? `Week of ${dayName(bar.day)}` : dayName(bar.day, true));
  const shown = hover !== null ? bars[hover] : undefined;
  const hasListening = bars.some((bar) => bar.listen_ms > 0);
  const hasReading = bars.some((bar) => bar.read_ms > 0);
  return (
    <div className="stat-chart">
      {hasListening && hasReading && (
        <div className="stat-legend">
          <span>
            <i className="read" /> Reading
          </span>
          <span>
            <i className="listen" /> Listening
          </span>
        </div>
      )}
      <div className="stat-plot" onPointerLeave={() => setHover(null)}>
        <div className="stat-scale" aria-hidden="true">
          <span>{formatTime(top)}</span>
          <span>{formatTime(top / 2)}</span>
          <span>0</span>
        </div>
        <div className="stat-bars" role="img" aria-label={`${weekly ? "Weekly" : "Daily"} reading and listening time; the table below has the figures`}>
          {bars.map((bar, index) => (
            <div
              key={bar.day}
              className="stat-bar"
              data-hover={hover === index || undefined}
              onPointerEnter={() => setHover(index)}
              onPointerDown={() => setHover(index)}
            >
              {bar.listen_ms > 0 && <div className="listen" style={{ height: `${(bar.listen_ms / top) * 100}%` }} />}
              {bar.read_ms > 0 && <div className="read" style={{ height: `${(bar.read_ms / top) * 100}%` }} />}
            </div>
          ))}
        </div>
        {shown && hover !== null && (
          <div
            className="stat-tip glass"
            // Near either end the note hangs inwards, so it stays on the page.
            data-side={hover < bars.length * 0.25 ? "start" : hover > bars.length * 0.75 ? "end" : undefined}
            style={{ left: `${((hover + 0.5) / bars.length) * 100}%` }}
            role="status"
          >
            <strong>{name(shown)}</strong>
            {shown.read_ms > 0 && (
              <span>
                <i className="read" /> Reading {formatTime(shown.read_ms)}
              </span>
            )}
            {shown.listen_ms > 0 && (
              <span>
                <i className="listen" /> Listening {formatTime(shown.listen_ms)}
              </span>
            )}
            {shown.read_ms + shown.listen_ms === 0 && <span>Nothing</span>}
          </div>
        )}
      </div>
      <div className="stat-ends" aria-hidden="true">
        <span>{dayName(bars[0]!.day)}</span>
        <span>{weekly ? `Week of ${dayName(bars.at(-1)!.day)}` : "Today"}</span>
      </div>
      <details>
        <summary>Show as a table</summary>
        <table>
          <thead>
            <tr>
              <th>{weekly ? "Week of" : "Day"}</th>
              <th>Reading</th>
              <th>Listening</th>
            </tr>
          </thead>
          <tbody>
            {bars
              .filter((bar) => bar.read_ms + bar.listen_ms > 0)
              .map((bar) => (
                <tr key={bar.day}>
                  <td>{dayName(bar.day, !weekly)}</td>
                  <td>{formatTime(bar.read_ms)}</td>
                  <td>{formatTime(bar.listen_ms)}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
