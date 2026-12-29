// Shapes of the server's JSON, as documented in docs/api.md.

export type EditionKind = "epub" | "pdf" | "audio";

export interface User {
  id: string;
  username: string;
  display_name: string;
  is_admin: boolean;
}

export interface ServerInfo {
  name: string;
  version: string;
  api_version: number;
  needs_setup: boolean;
  /** Whether an administrator may add files to the library through the API. */
  uploads?: boolean;
  /** The OPDS catalogue at `<server>/opds`, for e-readers and other reading apps. */
  opds?: boolean;
  /** KOReader's progress sync at `<server>/kosync`. */
  kosync?: boolean;
  auth: {
    password: boolean;
    trusted_header: boolean;
    /** Single sign-on, when the server offers it: the provider's name for the button. */
    oidc?: { name: string } | null;
  };
}

export interface LoginResult {
  token: string;
  device_id: string;
  user: User;
}

export interface Device {
  id: string;
  name: string;
  platform: string | null;
  created_at: number;
  last_seen_at: number;
  current: boolean;
}

export interface Track {
  index: number;
  title: string | null;
  size: number;
  duration_ms: number;
  mime: string;
}

export interface Chapter {
  index: number;
  title: string | null;
  level: number;
  start_ms: number | null;
  href: string | null;
}

export interface Edition {
  id: string;
  work_id: string;
  kind: EditionKind;
  mime: string;
  size: number;
  file_hash: string;
  duration_ms: number | null;
  narrators: string[];
  publisher: string | null;
  published: string | null;
  identifier: string | null;
  has_cover: boolean;
  /** Why the server cannot use the file: "unreadable" or "damaged". */
  problem?: string | null;
  /** The file is copy-protected (DRM), which is why it is unreadable. */
  locked?: boolean;
  /** Editions of the other form (audiobook for a book, and the reverse) this one has a read-and-listen map with. */
  aligned_with?: string[];
  /** Those that tell the book too differently to be kept in step with this one. */
  differs_from?: string[];
  added_at: number;
  updated_at: number;
  tracks?: Track[];
  chapters?: Chapter[];
}

export interface Work {
  id: string;
  title: string;
  sort_title: string;
  authors: string[];
  series: string | null;
  series_index: number | null;
  description: string | null;
  language: string | null;
  cover_edition_id: string | null;
  /** Changes whenever the cover's picture does; goes in the cover's address. */
  cover_version?: number | null;
  /** An administrator edited the details, so scans leave them alone. */
  locked?: boolean;
  created_at: number;
  updated_at: number;
  editions: Edition[];
}

export interface WorkList {
  total: number;
  library_version: number;
  works: Work[];
}

/** Any JSON object: a Readium Locator for books, the audio shape for audio. */
export type LocatorJson = Record<string, unknown>;

export interface AudioLocator {
  type: "audio";
  position_ms: number;
  track: number;
  track_position_ms: number;
}

export interface ProgressRow {
  edition_id: string;
  locator: LocatorJson;
  percent: number;
  finished: boolean;
  updated_at: number;
  server_updated_at?: number;
  device_id?: string | null;
}

export type AnnotationKind = "highlight" | "note" | "bookmark";

export interface Annotation {
  /** A UUID made up by the device that created it. */
  id: string;
  edition_id: string;
  kind: AnnotationKind;
  locator: LocatorJson;
  /** The note, if any. */
  text: string | null;
  /** A colour name: yellow, green, blue, pink or purple. */
  color: string | null;
  created_at: number;
  updated_at: number;
  deleted: boolean;
  server_updated_at?: number;
  device_id?: string | null;
}

/** A shelf the user made. Its members are part of the row, in order. */
export interface Collection {
  /** A UUID made up by the device that created it. */
  id: string;
  name: string;
  work_ids: string[];
  created_at: number;
  updated_at: number;
  deleted: boolean;
  server_updated_at?: number;
  device_id?: string | null;
}

/** Handwriting over one page of a PDF, as pulls carry it: without the drawing itself. */
export interface InkRow {
  edition_id: string;
  /** 0-based. */
  page: number;
  /** Bytes of the PNG picture of the drawing; 0 when the device sent none. */
  preview_size: number;
  updated_at: number;
  deleted: boolean;
}

export type BookStatus = "want" | "reading" | "finished" | "dropped";

/** What a person says about a book as a whole; one per work. */
export interface BookState {
  work_id: string;
  status: BookStatus | null;
  /** 0.5 to 5 in half stars. */
  rating: number | null;
  finished_at?: number | null;
  updated_at: number;
}

/** One unbroken stretch of reading or listening on one device. */
export interface SessionRow {
  /** A UUID made up by the device. */
  id: string;
  edition_id: string | null;
  kind: "read" | "listen";
  started_at: number;
  /** Time by the clock on the wall, pauses left out. */
  duration_ms: number;
  /** The date on the device when the session began: 2026-12-15. */
  day: string;
  /** Characters on the pages that were read, and how long those pages took. */
  chars?: number;
  chars_ms?: number;
  updated_at: number;
  deleted: boolean;
}

/** A font file someone added for themselves. */
export interface OwnFont {
  id: string;
  family: string;
  weight: number;
  italic: boolean;
  /** The weights a variable font covers, `200 900`. */
  weights: string | null;
  format: "ttf" | "otf" | "woff" | "woff2";
  size: number;
  created_at: number;
}

/** A passage of a book that has the words searched for. */
export interface InsidePlace {
  /** A chapter's file, or `page=12`. */
  href: string;
  /** Characters into it. */
  offset: number;
  fraction: number;
  chapter?: string;
  text: string;
  /** Where the words are in `text`: start and length. */
  marks: [number, number][];
}

export interface InsideFound {
  work: Work;
  edition_id: string;
  kind: "epub" | "pdf";
  count: number;
  places: InsidePlace[];
}

/** `GET /api/search/inside`. */
export interface InsideResults {
  results: InsideFound[];
  more: boolean;
  /** Books whose words the server has not taken in yet. */
  waiting: number;
}

export interface DayTime {
  day: string;
  read_ms: number;
  listen_ms: number;
}

/** `GET /api/stats`. */
export interface ReadingStats {
  from: string;
  to: string;
  /** `words_a_minute` is null until enough pages were measured, and missing on older servers. */
  total: { read_ms: number; listen_ms: number; sessions: number; days: number; words_a_minute?: number | null };
  days: DayTime[];
  books: { work_id: string | null; title: string | null; read_ms: number; listen_ms: number; last_at: number }[];
  streak: { current: number; longest: number; last_day: string | null };
  /** Not there on servers older than the goals. */
  goals?: Goals;
}

export interface Goals {
  minutes_a_day: number | null;
  books_a_year: number | null;
  today_ms: number;
  days_met: number;
  books_this_year: number;
}

/** `GET /api/works/{id}/stats`. */
export interface WorkStats {
  work_id: string;
  read_ms: number;
  listen_ms: number;
  sessions: number;
  first_at: number | null;
  last_at: number | null;
  days: DayTime[];
}

export interface PushResult<Row = ProgressRow> {
  id: string;
  status: "applied" | "stale" | "rejected";
  reason?: string;
  current?: Row;
}

export interface PushResponse {
  seq: number;
  progress: PushResult[];
  annotations?: PushResult<Annotation>[];
  collections?: PushResult<Collection>[];
  /** Missing from servers older than reading stats. */
  sessions?: PushResult<SessionRow>[];
  /** Missing from servers older than book states. */
  states?: PushResult<BookState>[];
}

export interface PullResponse {
  progress: ProgressRow[];
  annotations?: Annotation[];
  collections?: Collection[];
  states?: BookState[];
  ink?: InkRow[];
  seq: number;
  /** Names the server's run of sequence numbers; a restore renews it. Missing from older servers. */
  history?: string;
  has_more: boolean;
  library_version: number;
}

export interface ScanStatus {
  running: boolean;
  last_started_at: number | null;
  last_finished_at: number | null;
  last_error: string | null;
  last_summary: Record<string, number> | null;
}

/** `GET /api/library/problems`: a book that is in the library but cannot be used. */
export interface LibraryProblem {
  edition_id: string;
  work_id: string;
  title: string;
  kind: EditionKind;
  path: string;
  problem: string;
  /** The file is copy-protected (DRM). */
  locked?: boolean;
}

/** `GET /api/users` (administrators). */
export interface UserRow extends User {
  created_at: number;
}

/** One request to line up a book with its audiobook, as the aligner works through it (docs/api.md, "Alignment jobs"). */
/** A book and an audiobook, now two titles, that the server takes for one. */
/** A place in one edition, found again in another of the same title. */
export interface SamePlace {
  href: string;
  offset: number;
  progression: number;
  percent: number;
  /** The very words were found; otherwise it is as far through the book. */
  exact: boolean;
}

export interface PairSuggestion {
  ebook: Work;
  /** The audiobook, or the PDF where `form` says so. */
  audiobook: Work;
  /** What the second one is; a server from before PDFs were matched does not say. */
  form?: "audio" | "pdf";
  /** 0 to 1. */
  confidence: number;
  /** Why, as a sentence without its full stop. */
  reason: string;
}

export interface BuiltInAligner {
  /** At work, but fetching its speech model first. */
  preparing: boolean;
  /** Why it is not working, if it is not; it tries again by itself. */
  problem: string | null;
}

export interface AlignmentJobs {
  jobs: AlignmentJob[];
  /** When an aligner last asked for work; missing on older servers. */
  aligner_seen_at?: number | null;
  /** The aligner built into the server: null when it is off, missing on older servers. */
  aligner?: BuiltInAligner | null;
}

export interface AlignmentJob {
  id: string;
  ebook_edition_id: string;
  audio_edition_id: string;
  status: "queued" | "running" | "done" | "failed";
  /** 0 to 1. */
  progress: number;
  message: string | null;
  worker: string | null;
  created_at: number;
  started_at: number | null;
  heartbeat_at: number | null;
  finished_at: number | null;
}
