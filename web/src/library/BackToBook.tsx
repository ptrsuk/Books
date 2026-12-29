import { carryOn } from "../align/switching";
import type { Edition, Work } from "../api/types";
import { usePlayer } from "../player/playback";
import { BookIcon, HeadphonesIcon } from "../ui/icons";
import { Cover } from "./Cover";

/** The way back to the book in hand from the library. The audiobook that is playing has a bar of its own. */
export function BackToBook({ work, edition, twin, left }: { work: Work; edition: Edition; twin?: Edition; left: string }) {
  const player = usePlayer();
  if (player.status === "ready" && player.work) return null;
  const go = (each: Edition) => `${each.kind === "audio" ? "Listen to" : "Read"} ${work.title}`;
  const icon = (each: Edition) => (each.kind === "audio" ? <HeadphonesIcon /> : <BookIcon />);
  return (
    <div className="back-to-book">
      <button onClick={() => void carryOn(work, edition)} aria-label={`${go(edition)}, ${left}`}>
        <Cover work={work} />
        <span className="words">
          <b>{work.title}</b>
          <small>{left[0]!.toUpperCase() + left.slice(1)}</small>
        </span>
        {!twin && icon(edition)}
      </button>
      {twin &&
        [edition, twin]
          .sort((a) => (a.kind === "audio" ? -1 : 1))
          .map((each) => (
            <button key={each.id} aria-label={go(each)} onClick={() => void carryOn(work, each)}>
              {icon(each)}
            </button>
          ))}
    </div>
  );
}
