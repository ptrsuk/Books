import { useEffect, useState, type CSSProperties } from "react";
import type { PageLine } from "./prefs";
import { SIDE, textureUrl, type Texture } from "./texture";

/** The page's paper, over its text and under the bars. */
export function PageTexture({ texture, dark }: { texture: Texture; dark: boolean }) {
  const url = textureUrl(texture, dark);
  if (!url) return null;
  // Two dots to a pixel, as on the sharp screens it is meant for.
  const style: CSSProperties = { backgroundImage: `url(${url})`, backgroundSize: `${SIDE / 2}px`, mixBlendMode: dark ? "screen" : "multiply" };
  return <div className="page-texture" aria-hidden="true" data-texture={texture} style={style} />;
}

export type LineTexts = Record<Exclude<PageLine, "none" | "clock">, string>;

/** One line of the small print around the page. */
export function Line({ line, texts }: { line: PageLine; texts: LineTexts }) {
  if (line === "clock") return <Clock />;
  return <span>{line === "none" ? "" : (texts[line] ?? "")}</span>;
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 10_000);
    return () => window.clearInterval(timer);
  }, []);
  return <span>{now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>;
}
