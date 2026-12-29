// Where each picked or dropped file goes in the server's library folder.
// The scanner reads titles and authors from the files themselves, so the
// folder names only keep the files of one book together.

export const BOOK_TYPES = ["epub", "pdf", "cbz", "mobi", "azw", "azw3", "prc", "fb2", "fbz", "txt"];
export const AUDIO_TYPES = ["m4b", "m4a", "mp3", "flac", "opus", "ogg", "oga", "aac", "wav"];
const SIDE_TYPES = ["jpg", "jpeg", "png", "webp", "json", "opf", "cue", "nfo"];
/** For the file picker. */
export const ACCEPT = [...BOOK_TYPES, ...AUDIO_TYPES].map((type) => `.${type}`).join(",");

export interface Picked<F = unknown> {
  file: F;
  name: string;
  /** The path inside a dropped or picked folder, folder name first. */
  relativePath?: string;
}

export interface Planned<F = unknown> {
  file: F;
  name: string;
  /** Path below the library folder. */
  path: string;
}

export const typeOf = (name: string) => (name.includes(".") ? name.split(".").pop()!.toLowerCase() : "");
const stem = (name: string) => name.replace(/\.[^.]+$/, "");

/** A name the server accepts as one part of a path: no slashes, no leading dot. */
export function safePart(text: string): string {
  const cleaned = text
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "");
  return cleaned || "Untitled";
}

/** What the files of a many-file audiobook have in common, for its folder's name. */
export function commonName(names: string[]): string {
  if (names.length === 0) return "";
  let prefix = stem(names[0]!);
  for (const name of names.slice(1)) {
    const other = stem(name);
    let length = 0;
    while (length < prefix.length && length < other.length && prefix[length] === other[length]) length += 1;
    prefix = prefix.slice(0, length);
  }
  // Drop a trailing track number and the punctuation before it.
  return prefix.replace(/[\s\-_.,(#[]*(part|track|disc|cd|chapter)?[\s\-_.,(#[]*\d*$/i, "").trim();
}

export interface Plan<F> {
  uploads: Planned<F>[];
  /** Names of files of a kind the library does not take. */
  skipped: string[];
  /** Loose audio files that will become one audiobook, if there are several. */
  looseAudio: number;
  /** The name that audiobook gets when none is typed. */
  suggested: string;
}

/**
 * Files from a folder keep their places in it. Loose books and single-file
 * audiobooks get a folder each. Several loose audio files together are taken
 * as the parts of one audiobook and share the folder `audiobookName`.
 */
export function planUploads<F>(picked: Picked<F>[], audiobookName: string): Plan<F> {
  const uploads: Planned<F>[] = [];
  const skipped: string[] = [];
  const loose: Picked<F>[] = [];
  for (const item of picked) {
    const type = typeOf(item.name);
    const inFolder = item.relativePath?.includes("/");
    if (inFolder) {
      const parts = item.relativePath!.split("/").filter(Boolean);
      if (parts.some((part) => part.startsWith(".")) || ![...BOOK_TYPES, ...AUDIO_TYPES, ...SIDE_TYPES].includes(type)) {
        skipped.push(item.name);
        continue;
      }
      uploads.push({ file: item.file, name: item.name, path: parts.map(safePart).join("/") });
    } else if (BOOK_TYPES.includes(type) || type === "m4b") {
      uploads.push({ file: item.file, name: item.name, path: `${safePart(stem(item.name))}/${safeFile(item.name)}` });
    } else if (AUDIO_TYPES.includes(type)) {
      loose.push(item);
    } else {
      skipped.push(item.name);
    }
  }
  const suggested = safePart(commonName(loose.map((item) => item.name)) || "Audiobook");
  if (loose.length === 1) {
    const only = loose[0]!;
    uploads.push({ file: only.file, name: only.name, path: `${safePart(stem(only.name))}/${safeFile(only.name)}` });
  } else {
    const folder = audiobookName.trim() ? safePart(audiobookName) : suggested;
    for (const item of loose) uploads.push({ file: item.file, name: item.name, path: `${folder}/${safeFile(item.name)}` });
  }
  return { uploads, skipped, looseAudio: loose.length, suggested };
}

function safeFile(name: string): string {
  const type = typeOf(name);
  return `${safePart(stem(name))}.${type}`;
}
