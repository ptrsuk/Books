import { useState } from "react";
import type { Work } from "../api/types";
import { getApi } from "../session";
import { coverFit } from "./coverfit";
import { BookIcon, HeadphonesIcon, DownloadedIcon } from "../ui/icons";

// Cloth-binding colours for books with no cover of their own, top to bottom.
const GRADIENTS = [
  ["#6f8f5d", "#3f5a36"],
  ["#8f7658", "#5c4631"],
  ["#8a5674", "#59304c"],
  ["#87514d", "#5a2f2d"],
  ["#587f8f", "#2f4d5a"],
  ["#5d6a9a", "#353d66"],
  ["#9a7b45", "#66501f"],
  ["#6a6a72", "#3c3c44"],
];

/** The colour a book is known by when it has no cover: used by the player's backdrop too. */
export function coverColour(work: Work): string {
  return GRADIENTS[hash(work.id) % GRADIENTS.length]![0]!;
}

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
  // A picture that would not load is not tried again until the cover changes.
  const address = getApi().coverUrl(work, !large);
  const [failedFor, setFailed] = useState<string | null>(null);
  // In a list every cover has one shape. On its own page, large, it keeps the shape it was drawn in.
  const [shape, setShape] = useState<{ of: string; ratio: number; whole: boolean } | null>(null);
  const url = failedFor === address ? null : address;
  const [from, to] = GRADIENTS[hash(work.id) % GRADIENTS.length]!;
  const kinds = new Set(work.editions.map((edition) => edition.kind));
  const audioOnly = kinds.size === 1 && kinds.has("audio");

  const isSquare = square || (large && square === undefined && audioOnly);
  const known = shape && shape.of === address ? shape : null;
  const whole = !large && !isSquare && known?.whole;

  return (
    <span
      data-cover={work.id}
      className={`cover${isSquare ? " square" : ""}${whole ? " whole" : ""}`}
      style={large && !isSquare && known ? { aspectRatio: known.ratio } : undefined}
    >
      {url && whole && <img className="behind" src={url} alt="" aria-hidden="true" />}
      {url ? (
        <img
          src={url}
          alt=""
          // The small one is there already, and stands in until the large one has come.
          style={large ? { background: `url("${getApi().coverUrl(work, true)}") center / cover` } : undefined}
          loading="lazy"
          decoding="async"
          onLoad={({ currentTarget: { naturalWidth: w, naturalHeight: h } }) => {
            if (w && h) setShape({ of: url, ratio: Math.min(1, Math.max(0.58, w / h)), whole: coverFit(w, h) === "whole" });
          }}
          onError={() => setFailed(address)}
        />
      ) : (
        <span className="placeholder" aria-hidden="true" style={{ background: `linear-gradient(180deg, ${from}, ${to})` }}>
          <b>{work.title}</b>
          <small>{work.authors[0] ?? ""}</small>
        </span>
      )}
      {badges && (
        <span className="badges" aria-hidden="true">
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
