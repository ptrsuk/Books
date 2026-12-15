import type { BookStatus, Work } from "../api/types";
import { getSync, useAllProgress, useBookStates } from "../sync";
import { STATUS_LABEL, standingOf } from "./standing";

const STATUSES: BookStatus[] = ["want", "reading", "finished", "dropped"];

/** Where the book stands for this reader, and their rating; both can be changed here. */
export function WorkStanding({ work }: { work: Work }) {
  const progress = useAllProgress();
  const states = useBookStates();
  const state = states[work.id];
  const now = standingOf(work, progress, states).status;
  const rating = state?.rating ?? null;

  const say = (status: BookStatus | null) =>
    getSync().saveState({
      work_id: work.id,
      status,
      rating,
      finished_at: status === "finished" ? Date.now() : null,
    });
  const rate = (stars: number | null) =>
    getSync().saveState({
      work_id: work.id,
      status: state?.status ?? null,
      rating: stars,
      finished_at: state?.finished_at ?? null,
    });

  return (
    <div className="standing">
      <label>
        <span className="visually-hidden">Reading list</span>
        <select
          className="select"
          value={now ?? ""}
          onChange={(event) => say((event.target.value || null) as BookStatus | null)}
        >
          <option value="">Not on a list</option>
          {STATUSES.map((status) => (
            <option key={status} value={status}>
              {STATUS_LABEL[status]}
            </option>
          ))}
        </select>
      </label>
      <div className="stars" role="group" aria-label="Your rating">
        {[1, 2, 3, 4, 5].map((star) => {
          const fill = rating === null ? 0 : Math.max(0, Math.min(1, rating - (star - 1)));
          return (
            <button
              key={star}
              aria-label={`${star} ${star === 1 ? "star" : "stars"}`}
              aria-pressed={rating === star}
              // The same star again takes the rating away.
              onClick={() => rate(rating === star ? null : star)}
            >
              <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
                <defs>
                  <clipPath id={`star-${work.id}-${star}`}>
                    <rect x="0" y="0" width={24 * fill} height="24" />
                  </clipPath>
                </defs>
                <path className="empty" d={STAR} />
                <path className="full" d={STAR} clipPath={`url(#star-${work.id}-${star})`} />
              </svg>
            </button>
          );
        })}
      </div>
    </div>
  );
}

const STAR =
  "M12 3.2l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.4 9.5l6-.8z";
