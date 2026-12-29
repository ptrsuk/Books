// The colours of the app come from the cover of the book in hand. The rule is
// the same in the app: BooksCore/CoverColours.swift, tested with the same covers.

export interface CoverColours {
  /** Behind everything: the cover's darker colour, taken right down. */
  ground: string;
  /** Buttons and meters: its lighter colour, clear to see on the ground. */
  accent: string;
  /** Words on the accent. */
  onAccent: string;
  /** Chapter names on a light page. */
  heading: string;
}

const GOLD = 44;
/** How deep the ground is under a cover with next to no colour. */
const GREY = 0.12;
const BINS = 24;
const STEP = 360 / BINS;

function toHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const c = max - min;
  if (c === 0) return [0, 0, l];
  const s = c / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / c + 6) % 6 : max === g ? (b - r) / c + 2 : (r - g) / c + 4;
  return [h * 60, s, l];
}

function rgb(h: number, s: number, l: number): [number, number, number] {
  const a = s * Math.min(l, 1 - l);
  const part = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [part(0), part(8), part(4)];
}

const hex = (h: number, s: number, l: number) =>
  `#${rgb(h, s, l)
    .map((part) => Math.round(part * 255).toString(16).padStart(2, "0"))
    .join("")}`;

function light(h: number, s: number, l: number): number {
  const [r, g, b] = rgb(h, s, l).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const within = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

function made(groundHue: number, groundDepth: number, found: number, accentDepth: number): CoverColours {
  // Brass, ochre and sand all shine as gold.
  const accentHue = found >= 25 && found <= 60 ? (found + 3 * GOLD) / 4 : found;
  const groundS = groundDepth === GREY ? GREY : within(groundDepth * 1.15, 0.36, 0.6);
  const ground = light(groundHue, groundS, 0.14);
  const accentS = within(accentDepth, 0.8, 0.86);
  let accentL = 0.66;
  while (accentL < 0.92 && contrast(light(accentHue, accentS, accentL), ground) < 8) accentL += 0.02;
  // On the darkest of the light pages it still has to be read.
  let headingL = 0.26;
  while (headingL > 0.06 && contrast(light(groundHue, groundS, headingL), 0.72) < 7) headingL -= 0.02;
  return {
    ground: hex(groundHue, groundS, 0.14),
    accent: hex(accentHue, accentS, accentL),
    onAccent: hex(groundHue, groundS, 0.1),
    heading: hex(groundHue, groundS, headingL),
  };
}

/** The colours of a picture, from its dots as red, green, blue and one more, 0 to 255. */
export function coverColours(dots: ArrayLike<number>): CoverColours {
  const weight = new Array<number>(BINS).fill(0);
  const depth = new Array<number>(BINS).fill(0);
  const height = new Array<number>(BINS).fill(0);
  /** How far past the start of its bin each colour is. */
  const past = new Array<number>(BINS).fill(0);
  let all = 0;
  for (let at = 0; at + 3 < dots.length; at += 4) {
    const [r, g, b] = [dots[at]! / 255, dots[at + 1]! / 255, dots[at + 2]! / 255];
    const c = Math.max(r, g, b) - Math.min(r, g, b);
    if (c < 0.05) continue;
    const [h, s, l] = toHsl(r, g, b);
    const bin = Math.min(BINS - 1, Math.floor(h / STEP));
    weight[bin]! += c;
    depth[bin]! += c * s;
    height[bin]! += c * l;
    past[bin]! += c * (h - bin * STEP);
    all += c;
  }
  // Next to no colour: ink blue and gold.
  if (all <= (dots.length / 4) * 0.04) return made(205, GREY, GOLD, 0.7);
  const near = (bin: number) => [bin, (bin + 1) % BINS, (bin + BINS - 1) % BINS];
  const sum = (of: number[], bin: number) => near(bin).reduce((total, each) => total + of[each]!, 0);
  const best = (allowed: (bin: number) => boolean) => {
    let found = -1;
    for (let bin = 0; bin < BINS; bin++) if (allowed(bin) && (found < 0 || sum(weight, bin) > sum(weight, found))) found = bin;
    return found;
  };
  const about = (bin: number) => {
    const found = sum(weight, bin);
    const total = found || 1;
    // Of the bin and its neighbours the middle, so that a colour on the edge of two is still itself.
    const [here, after, before] = near(bin) as [number, number, number];
    const turn = (sum(past, bin) + STEP * (weight[after]! - weight[before]!)) / total;
    return { hue: (here * STEP + turn + 360) % 360, s: sum(depth, bin) / total, l: sum(height, bin) / total, weight: found };
  };
  const main = about(best(() => true));
  const mainBin = Math.floor(main.hue / STEP) % BINS;
  const apart = (bin: number) => Math.min(Math.abs(bin - mainBin), BINS - Math.abs(bin - mainBin));
  const isWarm = (hue: number) => hue < 100 || hue >= 330;
  // A red book stays red, whatever else is on it.
  if (main.hue >= 330 || main.hue < 20) return made(main.hue, main.s, GOLD, 0.75);
  // Gold on blue, whichever of the two there is more of.
  const across = about(best((bin) => apart(bin) >= 3 && isWarm((bin + 0.5) * STEP) !== isWarm(main.hue)));
  if (across.weight >= main.weight * 0.05) {
    const [cool, bright] = isWarm(main.hue) ? [across, main] : [main, across];
    return made(cool.hue, cool.s, bright.hue, bright.s);
  }
  const other = about(best((bin) => apart(bin) >= 3));
  if (other.weight >= main.weight * 0.04) {
    // Of two alike the darker is the ground and the lighter stands out on it.
    const [dark, bright] = main.l <= other.l ? [main, other] : [other, main];
    return made(dark.hue, dark.s, bright.hue, bright.s);
  }
  const warm = main.hue >= 15 && main.hue <= 70;
  return made(main.hue, main.s, warm ? main.hue : GOLD, warm ? main.s : 0.75);
}

/** For a book without a cover, from the colour it is bound in. */
export function plainColours(colour: string): CoverColours {
  const parts = [1, 3, 5].map((at) => Number.parseInt(colour.slice(at, at + 2), 16));
  return coverColours([...parts, 255]);
}
