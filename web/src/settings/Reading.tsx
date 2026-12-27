import { useState } from "react";
import { installFonts } from "../reader/fonts";
import { PageTexture } from "../reader/PageLook";
import { FONTS, resolveTheme, useReaderPrefs } from "../reader/prefs";
import { SettingsPanel } from "../reader/SettingsPanel";
import { useDark } from "../reader/useSystemDark";

const TEXT =
  "The wind came round the corner of the house as if it had been waiting there all evening. She turned up her collar, looked once at the lit window behind her, and went down the steps to the road.";

installFonts();

/** How books look, for every book that has no look of its own. */
export function ReadingCard() {
  const [open, setOpen] = useState(false);
  return (
    <section className="card" aria-label="Reading">
      <h3>Reading</h3>
      <SamplePage />
      <div className="row">
        <div className="label">
          Text and page
          <small>Font, size, spacing, page colours and paper, for every book. In an open book, “Only for this book” gives it a look of its own.</small>
        </div>
        <button className="button small" onClick={() => setOpen(true)}>
          Change
        </button>
      </div>
      {open && <SettingsPanel kind="epub" onClose={() => setOpen(false)} />}
    </section>
  );
}

/** What a page looks like with these settings, near enough. */
function SamplePage() {
  const prefs = useReaderPrefs();
  const theme = resolveTheme(prefs, useDark());
  return (
    <div className="sample-page" role="img" aria-label="A sample page" style={{ background: theme.background, color: theme.text }}>
      <div
        style={{
          padding: `0 ${Math.max(14, prefs.margins)}px`,
          fontFamily: FONTS.find((font) => font.key === prefs.font)?.stack ?? 'Georgia, "Noto Serif", serif',
          fontSize: `${17 * prefs.fontSize}px`,
          fontWeight: prefs.fontWeight ?? undefined,
          lineHeight: prefs.lineHeight ?? 1.5,
          letterSpacing: prefs.letterSpacing === null ? undefined : `${prefs.letterSpacing}em`,
          wordSpacing: prefs.wordSpacing === null ? undefined : `${prefs.wordSpacing}em`,
          textAlign: prefs.textAlign === "justify" ? "justify" : "start",
          hyphens: prefs.hyphens ? "auto" : undefined,
        }}
      >
        <h4>Chapter One</h4>
        <p>{TEXT}</p>
      </div>
      <PageTexture texture={prefs.texture} dark={theme.dark} />
    </div>
  );
}
