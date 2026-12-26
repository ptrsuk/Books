import { useEffect, useRef, useState } from "react";
import { useDialogFocus } from "../ui/dialog";
import { showToast } from "../ui/toasts";
import { CARD_STYLES, drawQuoteCard, type CardStyle, type Quote } from "./cardPicture";
import "./notes.css";

/** A highlight as a picture: choose how it looks, then share or save it. */
export function QuoteCard({ quote, onClose }: { quote: Quote; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useDialogFocus<HTMLElement>();
  const [style, setStyle] = useState<CardStyle>("cream");
  useEffect(() => {
    let alive = true;
    const draw = () => alive && canvas.current && drawQuoteCard(canvas.current, quote, style);
    draw();
    // Again in the right typeface, if that had not been needed yet.
    void document.fonts?.load('500 40px Literata', quote.text).then(draw, () => {});
    return () => {
      alive = false;
    };
  }, [quote, style]);

  const send = async () => {
    const picture = await new Promise<Blob | null>((done) => canvas.current?.toBlob(done, "image/png"));
    if (!picture) return showToast({ title: "The picture could not be made" });
    const file = new File([picture], "quote.png", { type: "image/png" });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file] });
        return;
      } catch (error) {
        if ((error as Error).name === "AbortError") return;
      }
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(picture);
    link.download = "quote.png";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };

  return (
    <div
      className="scrim"
      onClick={(event) => event.target === event.currentTarget && onClose()}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
    >
      <section className="sheet quote-card glass" role="dialog" aria-label="Quote card" ref={box} tabIndex={-1}>
        <canvas ref={canvas} role="img" aria-label={`“${quote.text}” ${quote.title}`} />
        <div className="segmented" role="group" aria-label="Look">
          {CARD_STYLES.map((each) => (
            <button key={each.name} aria-pressed={style === each.name} onClick={() => setStyle(each.name)}>
              {each.label}
            </button>
          ))}
        </div>
        <div className="note-actions">
          <button className="button" onClick={onClose}>
            Close
          </button>
          <button className="button primary" onClick={() => void send()}>
            {"canShare" in navigator ? "Share" : "Save picture"}
          </button>
        </div>
      </section>
    </div>
  );
}
