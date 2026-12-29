import { carryOn } from "../align/switching";
import type { Edition, Work } from "../api/types";
import { usePlayer } from "../player/playback";
import { BookIcon, HeadphonesIcon } from "../ui/icons";
import { Cover } from "./Cover";

/** The way back to the book in hand from further down the library. The audiobook that is playing has a bar of its own. */
export function BackToBook({ work, edition, left }: { work: Work; edition: Edition; left: string }) {
  const player = usePlayer();
  if (player.status === "ready" && player.work) return null;
  const audio = edition.kind === "audio";
  return (
    <button className="back-to-book" onClick={() => void carryOn(work, edition)} aria-label={`${audio ? "Listen to" : "Read"} ${work.title}, ${left}`}>
      <Cover work={work} />
      <span>
        <b>{work.title}</b>
        <small>{left[0]!.toUpperCase() + left.slice(1)}</small>
      </span>
      {audio ? <HeadphonesIcon /> : <BookIcon />}
    </button>
  );
}
