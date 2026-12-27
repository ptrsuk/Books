// What the page seems to be made of: a small tile of greys, laid over the
// page as shade, or as light on a dark one. The app works out the same tiles
// in PageTexture (app/BooksKit/Sources/BooksCore/PageLook.swift).

export type Texture = "none" | "paper" | "linen" | "parchment";
export const TEXTURES: { name: Texture; label: string }[] = [
  { name: "none", label: "Smooth" },
  { name: "paper", label: "Paper" },
  { name: "linen", label: "Linen" },
  { name: "parchment", label: "Parchment" },
];

/** The tile is this many dots across and down, two to a pixel of the page. */
export const SIDE = 256;

/** Numbers that look random and are the same every time. */
function dice(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 8) / 16_777_216;
  };
}

/** Smooth patches about `size` dots wide, from 0 to 1, that meet at the tile's edges. */
function patches(size: number, seed: number): Float64Array {
  const count = SIDE / size;
  const next = dice(seed);
  const corners = Array.from({ length: count * count }, next);
  const ease = (t: number) => t * t * (3 - 2 * t);
  const corner = (row: number, column: number) => corners[(row % count) * count + (column % count)]!;
  const out = new Float64Array(SIDE * SIDE);
  for (let y = 0; y < SIDE; y += 1) {
    const row = Math.floor(y / size);
    const down = ease((y % size) / size);
    for (let x = 0; x < SIDE; x += 1) {
      const column = Math.floor(x / size);
      const along = ease((x % size) / size);
      const top = corner(row, column) * (1 - along) + corner(row, column + 1) * along;
      const bottom = corner(row + 1, column) * (1 - along) + corner(row + 1, column + 1) * along;
      out[y * SIDE + x] = top * (1 - down) + bottom * down;
    }
  }
  return out;
}

/** How much is taken off each dot's light: 0 is none, 255 is all of it. */
export function tile(texture: Texture): Uint8Array {
  const shade = new Float64Array(SIDE * SIDE);
  const add = (size: number, depth: number, seed: number) => patches(size, seed).forEach((value, index) => (shade[index]! += value * depth));
  if (texture === "paper") {
    add(1, 0.035, 11);
    add(2, 0.035, 12);
    add(8, 0.02, 13);
  } else if (texture === "linen") {
    const next = dice(21);
    const down = Array.from({ length: SIDE }, () => 0.6 + 0.4 * next());
    const across = Array.from({ length: SIDE }, () => 0.6 + 0.4 * next());
    for (let y = 0; y < SIDE; y += 1) {
      for (let x = 0; x < SIDE; x += 1) {
        // Threads over and under one another, two dots thick.
        const over = ((x >> 1) + (y >> 1)) % 2 === 0;
        shade[y * SIDE + x] = (over ? 0.055 * down[x]! : 0.02 * across[y]!) + ((over ? x : y) % 2 === 1 ? 0.025 : 0);
      }
    }
  } else if (texture === "parchment") {
    // Broad and faint: any stronger, and it looks stained.
    add(128, 0.045, 31);
    add(64, 0.025, 32);
    add(4, 0.02, 33);
    add(1, 0.035, 34);
  }
  return Uint8Array.from(shade, (value) => Math.min(1, Math.max(0, value)) * 255);
}

const drawn = new Map<string, string>();

/** The tile as a picture for CSS, or null when there is none to draw. */
export function textureUrl(texture: Texture, dark: boolean): string | null {
  if (!TEXTURES.some((each) => each.name === texture) || texture === "none") return null;
  const key = `${texture} ${dark}`;
  const known = drawn.get(key);
  if (known) return known;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIDE;
  const context = canvas.getContext("2d");
  if (!context) return null;
  const picture = context.createImageData(SIDE, SIDE);
  tile(texture).forEach((value, index) => {
    const grey = dark ? value * 0.6 : 255 - value;
    picture.data.set([grey, grey, grey, 255], index * 4);
  });
  context.putImageData(picture, 0, 0);
  const url = canvas.toDataURL();
  drawn.set(key, url);
  return url;
}
