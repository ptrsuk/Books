import { useState } from "react";
import type { Work } from "../api/types";
import { getApi } from "../session";
import { BookIcon, HeadphonesIcon, DownloadedIcon } from "../ui/icons";

const GRADIENTS = [
  ["#ff9f0a", "#ff375f"],
  ["#5e5ce6", "#bf5af2"],
  ["#0a84ff", "#5ac8fa"],
  ["#30b0c7", "#34c759"],
  ["#ff6482", "#bf5af2"],
  ["#8e8e93", "#48484a"],
  ["#ac8e68", "#6e5a3c"],
  ["#32ade6", "#5856d6"],
];

function hash(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

interface Props {
  work: Work;
  /** Use the full-size image, for the detail sheet and the player. */
  large?: boolean;
  /** 0 to 1: draws a progress line along the bottom edge. */
  progress?: number;
  badges?: boolean;
  /** True when an edition is kept on this device. */
  kept?: boolean;
  square?: boolean;
}

/** A work's cover, or a drawn one carrying its title when it has none. */
export function Cover({ work, large, progress, badges, kept, square }: Props) {
  const [failed, setFailed] = useState(false);
  const url = failed ? null : getApi().coverUrl(work, !large);
  const [from, to] = GRADIENTS[hash(work.id) % GRADIENTS.length]!;
  const kinds = new Set(work.editions.map((edition) => edition.kind));
  const audioOnly = kinds.size === 1 && kinds.has("audio");

  return (
    <span className={`cover${square || (square === undefined && audioOnly) ? " square" : ""}`}>
      {url ? (
        <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : (
        <span className="placeholder" style={{ background: `linear-gradient(150deg, ${from}, ${to})` }}>
          <b>{work.title}</b>
          <small>{work.authors[0] ?? ""}</small>
        </span>
      )}
      {badges && (
        <span className="badges">
          {kept && (
            <span className="badge" title="Downloaded">
              <DownloadedIcon />
            </span>
          )}
          {(kinds.has("epub") || kinds.has("pdf")) && kinds.has("audio") && (
            <span className="badge" title="Book">
              <BookIcon />
            </span>
          )}
          {kinds.has("audio") && (
            <span className="badge" title="Audiobook">
              <HeadphonesIcon />
            </span>
          )}
          {kinds.has("pdf") && !kinds.has("epub") && <span className="badge">PDF</span>}
        </span>
      )}
      {progress !== undefined && progress > 0 && (
        <span className="cover-meter">
          <i style={{ width: `${Math.round(progress * 100)}%` }} />
        </span>
      )}
    </span>
  );
}
