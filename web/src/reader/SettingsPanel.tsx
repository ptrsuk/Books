import { useDialogFocus } from "../ui/dialog";
import type { CSSProperties, ReactNode } from "react";
import { MinusIcon, PlusIcon } from "../ui/icons";
import { installFonts } from "./fonts";
import {
  applyPreset,
  contrast,
  DEFAULT_PREFS,
  FONTS,
  keepForThisBook,
  matchesPreset,
  ownTheme,
  PAGE_LINES,
  PRESETS,
  saveCustomPreset,
  THEMES,
  updatePrefs,
  useCustomPreset,
  useOwnLook,
  useReaderPrefs,
  type PageLine,
  type ReaderPrefs,
  type ThemeName,
} from "./prefs";
import { TEXTURES } from "./texture";

interface Props {
  /** "fixed" is an EPUB whose pages are drawn exactly as its maker laid them out. */
  kind: "epub" | "pdf" | "fixed";
  /** A book set in vertical lines: each chapter is one sideways strip, so pages and columns do not apply. */
  sideways?: boolean;
  onClose: () => void;
}

// The font buttons are drawn in their own fonts.
installFonts();

/** Display settings. Changes apply to the page behind as they are made. */
export function SettingsPanel({ kind, sideways = false, onClose }: Props) {
  const prefs = useReaderPrefs();
  const box = useDialogFocus<HTMLElement>();
  const mine = useCustomPreset();
  const ownLook = useOwnLook();
  const presets = mine ? [...PRESETS, mine] : PRESETS;
  const matched = presets.some((preset) => matchesPreset(prefs, preset));

  // Turning pages and scrolling each keep a size of their own.
  const paged = prefs.pdfPaged !== false;
  const zoomNow = paged ? (prefs.pdfPageZoom ?? "page") : prefs.pdfZoom;
  const setZoom = (zoom: "fit" | "page" | number) => updatePrefs(paged ? { pdfPageZoom: zoom } : { pdfZoom: zoom });
  return (
    <div className="scrim clear" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="drawer settings-drawer glass" role="dialog" ref={box} aria-label="Display settings">
        <h2>Display</h2>

        {ownLook !== null && (
          <>
            <Toggle label="Only for this book" checked={ownLook} onChange={keepForThisBook} />
            {ownLook && <p className="panel-hint">Changes here are kept for this book. Your other books stay as they are.</p>}
          </>
        )}

        <Group label="Theme">
          <div className="swatches">
            <button
              className="swatch auto"
              aria-pressed={prefs.theme === "auto"}
              onClick={() => updatePrefs({ theme: "auto" })}
            >
              <span>Auto</span>
            </button>
            {[...THEMES, ownTheme(prefs)].map((theme) => (
              <button
                key={theme.name}
                className="swatch"
                aria-pressed={prefs.theme === theme.name}
                style={{ background: theme.background, color: theme.text }}
                onClick={() => updatePrefs({ theme: theme.name })}
              >
                <span>{theme.label}</span>
              </button>
            ))}
          </div>
          {prefs.theme === "auto" && (
            <>
              <Choice label="By day" value={prefs.autoLight} choices={pagesFor(false)} onChange={(autoLight) => updatePrefs({ autoLight })} />
              <Choice label="By night" value={prefs.autoDark} choices={pagesFor(true)} onChange={(autoDark) => updatePrefs({ autoDark })} />
            </>
          )}
          {prefs.theme === "custom" && (
            <>
              <ColorField label="Page colour" value={prefs.ownPage} onChange={(ownPage) => updatePrefs({ ownPage })} />
              <ColorField label="Text colour" value={prefs.ownInk} onChange={(ownInk) => updatePrefs({ ownInk })} />
              {contrast(prefs.ownPage, prefs.ownInk) < 4.5 && (
                <p className="panel-hint" role="status">
                  These two colours are close together, which is tiring to read.
                </p>
              )}
            </>
          )}
        </Group>

        {kind === "epub" && (
          <Group label="Paper">
            <div className="segmented">
              {TEXTURES.map(({ name, label }) => (
                <button key={name} aria-pressed={prefs.texture === name} onClick={() => updatePrefs({ texture: name })}>
                  {label}
                </button>
              ))}
            </div>
          </Group>
        )}

        <Group label="Warm pages">
          <div className="segmented">
            {(["off", "evenings", "always"] as const).map((warmth) => (
              <button key={warmth} aria-pressed={prefs.warmth === warmth} onClick={() => updatePrefs({ warmth })}>
                {warmth === "off" ? "Off" : warmth === "evenings" ? "Evenings" : "Always"}
              </button>
            ))}
          </div>
          {prefs.warmth === "evenings" && <p className="panel-hint">From 8 in the evening until 7 in the morning.</p>}
        </Group>
        {prefs.warmth !== "off" && (
          <Slider label="Warmth" field="warmthStrength" min={0.2} max={1} step={0.1} fallback={0.6} format={(v) => `${Math.round(v * 100)}%`} required />
        )}

        {kind !== "pdf" && kind !== "fixed" && (
          <Toggle label="Mark each word as it is said" checked={prefs.markWords} onChange={(markWords) => updatePrefs({ markWords })} />
        )}
        {kind === "pdf" ? (
          <>
            <Group label="Reading">
              <div className="segmented">
                <button aria-pressed={paged} onClick={() => updatePrefs({ pdfPaged: true })}>
                  Pages
                </button>
                <button aria-pressed={!paged} onClick={() => updatePrefs({ pdfPaged: false })}>
                  Scroll
                </button>
              </div>
              {paged && <Turning />}
            </Group>
            <Group label="Zoom">
              <div className="segmented">
                <button aria-pressed={zoomNow === "fit"} onClick={() => setZoom("fit")}>
                  Fit width
                </button>
                <button aria-pressed={zoomNow === "page"} onClick={() => setZoom("page")}>
                  Fit page
                </button>
              </div>
              <div className="segmented">
                {[0.75, 1, 1.5, 2].map((zoom) => (
                  <button key={zoom} aria-pressed={zoomNow === zoom} onClick={() => setZoom(zoom)}>
                    {zoom * 100}%
                  </button>
                ))}
              </div>
            </Group>
            <Group label="Pages side by side">
              <div className="segmented">
                {(["auto", "single", "double"] as const).map((pdfSpread) => (
                  <button key={pdfSpread} aria-pressed={prefs.pdfSpread === pdfSpread} onClick={() => updatePrefs({ pdfSpread })}>
                    {pdfSpread === "auto" ? "Auto" : pdfSpread === "single" ? "One" : "Two"}
                  </button>
                ))}
              </div>
            </Group>
            <Toggle label="Trim empty edges" checked={prefs.pdfTrim} onChange={(pdfTrim) => updatePrefs({ pdfTrim })} />
            <Toggle
              label="Darken pages in dark themes"
              checked={prefs.pdfDarkPages}
              onChange={(pdfDarkPages) => updatePrefs({ pdfDarkPages })}
            />
          </>
        ) : kind === "fixed" ? (
          <p className="drawer-empty">
            This book's pages are laid out as pictures, so its text cannot be restyled. Two pages show side by side on a wide screen.
          </p>
        ) : (
          <>
            <Group label="Style">
              <div className="presets">
                {presets.map((preset) => (
                  <button key={preset.name} aria-pressed={matchesPreset(prefs, preset)} onClick={() => applyPreset(preset)}>
                    {preset.name}
                  </button>
                ))}
                {!matched && (
                  <button className="save" onClick={saveCustomPreset}>
                    {mine ? "Replace Mine with this" : "Save as Mine"}
                  </button>
                )}
              </div>
            </Group>

            <Group label="Font">
              <div className="fonts">
                {FONTS.map((font) => (
                  <button
                    key={font.key}
                    aria-pressed={prefs.font === font.key}
                    style={{ fontFamily: font.stack ?? undefined }}
                    onClick={() => updatePrefs({ font: font.key })}
                  >
                    {font.label}
                  </button>
                ))}
              </div>
            </Group>

            <Group label="Text size">
              <div className="stepper">
                <button
                  className="icon-button"
                  aria-label="Smaller text"
                  disabled={prefs.fontSize <= 0.7}
                  onClick={() => updatePrefs({ fontSize: round(Math.max(0.7, prefs.fontSize - 0.1)) })}
                >
                  <MinusIcon />
                </button>
                <output>{Math.round(prefs.fontSize * 100)}%</output>
                <button
                  className="icon-button"
                  aria-label="Larger text"
                  disabled={prefs.fontSize >= 3}
                  onClick={() => updatePrefs({ fontSize: round(Math.min(3, prefs.fontSize + 0.1)) })}
                >
                  <PlusIcon />
                </button>
              </div>
            </Group>

            {!sideways && (
              <Group label="Layout">
                <div className="segmented">
                  <button aria-pressed={!prefs.scroll} onClick={() => updatePrefs({ scroll: false })}>
                    Pages
                  </button>
                  <button aria-pressed={prefs.scroll} onClick={() => updatePrefs({ scroll: true })}>
                    Scroll
                  </button>
                </div>
                {!prefs.scroll && <Turning />}
                {!prefs.scroll && (
                  <div className="segmented">
                    {(["auto", 1, 2] as const).map((columns) => (
                      <button
                        key={columns}
                        aria-pressed={prefs.columns === columns}
                        onClick={() => updatePrefs({ columns })}
                      >
                        {columns === "auto" ? "Auto columns" : columns === 1 ? "One" : "Two"}
                      </button>
                    ))}
                  </div>
                )}
              </Group>
            )}

            <Group label="Around the page">
              <Choice label="Top" value={prefs.topLine} choices={PAGE_LINES} onChange={(topLine: PageLine) => updatePrefs({ topLine })} />
              <Choice label="Bottom left" value={prefs.leftLine} choices={PAGE_LINES} onChange={(leftLine: PageLine) => updatePrefs({ leftLine })} />
              <Choice label="Bottom right" value={prefs.rightLine} choices={PAGE_LINES} onChange={(rightLine: PageLine) => updatePrefs({ rightLine })} />
              <p className="panel-hint">Shown in small print while the bars are away.</p>
            </Group>

            <Group label="Alignment">
              <div className="segmented">
                {(["original", "start", "justify"] as const).map((textAlign) => (
                  <button
                    key={textAlign}
                    aria-pressed={prefs.textAlign === textAlign}
                    onClick={() => updatePrefs({ textAlign })}
                  >
                    {textAlign === "original" ? "Original" : textAlign === "start" ? "Left" : "Justified"}
                  </button>
                ))}
              </div>
            </Group>

            <Group label="Hyphenation">
              <div className="segmented">
                {([null, true, false] as const).map((hyphens) => (
                  <button
                    key={String(hyphens)}
                    aria-pressed={prefs.hyphens === hyphens}
                    onClick={() => updatePrefs({ hyphens })}
                  >
                    {hyphens === null ? "Original" : hyphens ? "On" : "Off"}
                  </button>
                ))}
              </div>
            </Group>

            <Slider label="Line spacing" field="lineHeight" min={1} max={2.4} step={0.1} fallback={1.5} format={(v) => v.toFixed(1)} />
            <Slider label="Margins" field="margins" min={0} max={96} step={4} fallback={24} format={(v) => `${v}px`} required />
            <Slider label="Line width" field="lineLength" min={30} max={90} step={5} fallback={65} format={(v) => `${v} characters`} required />
            <Slider label="Paragraph spacing" field="paragraphSpacing" min={0} max={2.5} step={0.25} fallback={0} format={(v) => `${v} lines`} />
            <Slider label="First-line indent" field="paragraphIndent" min={0} max={3} step={0.25} fallback={1} format={(v) => `${v}em`} />
            <Slider label="Letter spacing" field="letterSpacing" min={0} max={0.5} step={0.0625} fallback={0} format={(v) => `${Math.round(v * 100) / 100}em`} />
            <Slider label="Word spacing" field="wordSpacing" min={0} max={1} step={0.125} fallback={0} format={(v) => `${v}em`} />
            <Slider label="Weight" field="fontWeight" min={300} max={800} step={100} fallback={400} format={(v) => String(v)} />
          </>
        )}

        <button className="button" onClick={() => updatePrefs({ ...DEFAULT_PREFS, ...pageOf(prefs) })}>
          Reset to the book's own style
        </button>
      </aside>
    </div>
  );
}

/** The page's colours, which are the reader's own choice and no part of the book's style. */
const pageOf = ({ theme, autoLight, autoDark, ownPage, ownInk, texture }: ReaderPrefs) => ({ theme, autoLight, autoDark, ownPage, ownInk, texture });

/** What "Auto" can turn to: the pages that suit the hour, and the reader's own. */
const pagesFor = (night: boolean): { name: ThemeName; label: string }[] => [
  ...THEMES.filter((theme) => theme.dark === night),
  { name: "custom", label: "Mine" },
];

function Choice<T extends string>({ label, value, choices, onChange }: { label: string; value: T; choices: { name: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <label className="choice">
      <span>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value as T)}>
        {choices.map((choice) => (
          <option key={choice.name} value={choice.name}>
            {choice.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="choice">
      <span>{label}</span>
      <input type="color" value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  );
}

const round = (value: number) => Math.round(value * 100) / 100;

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="setting" aria-label={label}>
      <h3>{label}</h3>
      {children}
    </section>
  );
}

/** Which way pages are swiped, and whether they glide. */
function Turning() {
  const { turnsDown, glide } = useReaderPrefs();
  return (
    <>
      <div className="segmented" role="group" aria-label="Turn pages">
        <button aria-pressed={!turnsDown} onClick={() => updatePrefs({ turnsDown: false })}>
          Swipe sideways
        </button>
        <button aria-pressed={turnsDown} onClick={() => updatePrefs({ turnsDown: true })}>
          Swipe down
        </button>
      </div>
      <Toggle label="Glide between pages" checked={glide} onChange={(glide) => updatePrefs({ glide })} />
    </>
  );
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="toggle">
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

type NumericField = {
  [K in keyof ReaderPrefs]: ReaderPrefs[K] extends number | null ? K : never;
}[keyof ReaderPrefs];

interface SliderProps {
  label: string;
  field: NumericField;
  min: number;
  max: number;
  step: number;
  /** Where the slider sits while the book's own value is in use. */
  fallback: number;
  format: (value: number) => string;
  /** The setting always has a value; there is no "Original". */
  required?: boolean;
}

function Slider({ label, field, min, max, step, fallback, format, required }: SliderProps) {
  const prefs = useReaderPrefs();
  const value = prefs[field] as number | null;
  const shown = value ?? fallback;
  return (
    <section className="setting" aria-label={label}>
      <h3>
        {label}
        <span>{value === null ? "Original" : format(shown)}</span>
        {!required && value !== null && (
          <button className="reset" onClick={() => updatePrefs({ [field]: null })}>
            Reset
          </button>
        )}
      </h3>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={shown}
        style={{ "--fill": `${((shown - min) / (max - min)) * 100}%` } as CSSProperties}
        onChange={(event) => updatePrefs({ [field]: Number(event.target.value) })}
      />
    </section>
  );
}
