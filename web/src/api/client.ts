import type { AiAbout, AiAnswer, AiAsk, AiBookAbout, AiDraft, AiModel, AiTest, AiUsage } from "../ai/types";
import type { AiBook, BookNotes } from "../ai/notes";
import type {
  AlignmentJobs,
  SamePlace, PairSuggestion,
  Annotation,
  BookState,
  Collection,
  Device,
  Edition,
  InsideResults,
  LoginResult,
  OwnFont,
  ProgressRow,
  PullResponse,
  PushResponse,
  ReadingStats,
  SessionRow,
  WorkStats,
  ScanStatus,
  LibraryProblem,
  ServerInfo,
  UserRow,
  User,
  Work,
  WorkList,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** The request never got an answer: offline, wrong address, or blocked. */
export class NetworkError extends Error {
  constructor(
    readonly url: string,
    /** The server was given time and said nothing, rather than refusing at once. */
    readonly timedOut = false,
  ) {
    super(timedOut ? "The server did not answer in time." : "The server could not be reached.");
    this.name = "NetworkError";
  }
}

/** How long an ordinary request may take before it is given up. */
export const REQUEST_TIMEOUT_MS = 20_000;
/** How long a download may go without a single byte arriving. */
export const STALL_TIMEOUT_MS = 30_000;
/** How many times a download that was cut off picks up where it stopped. */
const RESUMES = 4;

/**
 * A signal that aborts when the caller's does or when `ms` have passed, and
 * says which. A phone that has wandered out of Wi-Fi range does not refuse a
 * request: it leaves it hanging, for minutes if nothing gives up.
 */
function deadline(ms: number, outer?: AbortSignal) {
  const control = new AbortController();
  let timedOut = false;
  let timer = window.setTimeout(() => {
    timedOut = true;
    control.abort();
  }, ms);
  const follow = () => control.abort();
  if (outer?.aborted) control.abort();
  else outer?.addEventListener("abort", follow, { once: true });
  return {
    signal: control.signal,
    get timedOut() {
      return timedOut;
    },
    /** Starts the clock again: something arrived. */
    again() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timedOut = true;
        control.abort();
      }, ms);
    },
    done() {
      window.clearTimeout(timer);
      outer?.removeEventListener("abort", follow);
    },
  };
}

/**
 * Turns what a person types ("nas:8080", "https://example.org/books/") into
 * the server's base URL, without a trailing slash or a trailing `/api`.
 */
export function normalizeServerUrl(input: string): string {
  let text = input.trim();
  if (!text) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  const path = url.pathname.replace(/\/+$/, "").replace(/\/api$/, "");
  return `${url.origin}${path}`;
}

/** The server this page was loaded from, if the server is serving the app. */
export function ownServerUrl(): string {
  const here = new URL(".", window.location.href);
  return `${here.origin}${here.pathname.replace(/\/+$/, "")}`;
}

export class Api {
  /** Called when the server says the token is no longer valid. */
  onUnauthorized: (() => void) | null = null;

  constructor(
    readonly baseUrl: string,
    readonly token: string | null = null,
  ) {}

  /** An absolute URL for an API path such as `/works`. */
  url(path: string): string {
    return `${this.baseUrl}/api${path}`;
  }

  /**
   * A URL that carries the token, for `<img>`, `<audio>` and the WebSocket,
   * where the browser gives no way to set a header.
   */
  mediaUrl(path: string): string {
    const url = this.url(path);
    if (!this.token) return url;
    return `${url}${url.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(this.token)}`;
  }

  get authHeaders(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    init: { signal?: AbortSignal; keepalive?: boolean; timeoutMs?: number } = {},
  ): Promise<T> {
    const url = this.url(path);
    const { timeoutMs = REQUEST_TIMEOUT_MS, signal, ...rest } = init;
    const limit = deadline(timeoutMs, signal);
    try {
      return await this.answer<T>(url, method, body, { ...rest, signal: limit.signal });
    } catch (error) {
      if (limit.timedOut) throw new NetworkError(url, true);
      throw error;
    } finally {
      limit.done();
    }
  }

  private async answer<T>(url: string, method: string, body: unknown, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          ...this.authHeaders,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        ...init,
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new NetworkError(url);
    }
    if (!response.ok) {
      let code = "http_error";
      let message = `The server answered ${response.status}.`;
      try {
        const data = await response.json();
        if (data?.error?.code) code = data.error.code;
        if (data?.error?.message) message = data.error.message;
      } catch {
        // Not our JSON: probably a proxy's error page.
      }
      if (response.status === 401 && code === "unauthorized") this.onUnauthorized?.();
      throw new ApiError(response.status, code, message);
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  /**
   * Adds a file to the library folder (administrators, where the server
   * allows it). Sent with XMLHttpRequest, the only way to hear how far an
   * upload has got.
   */
  upload(path: string, file: Blob, onProgress?: (sent: number) => void, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open("POST", this.url(`/library/upload?path=${encodeURIComponent(path)}`));
      for (const [name, value] of Object.entries(this.authHeaders)) request.setRequestHeader(name, value);
      request.setRequestHeader("Content-Type", "application/octet-stream");
      request.upload.onprogress = (event) => onProgress?.(event.loaded);
      request.onload = () => {
        if (request.status >= 200 && request.status < 300) return resolve();
        let code = "http_error";
        let message = `The server answered ${request.status}.`;
        try {
          const data = JSON.parse(request.responseText);
          if (data?.error?.code) code = data.error.code;
          if (data?.error?.message) message = data.error.message;
        } catch {
          // Not our JSON: probably a proxy's error page.
        }
        if (request.status === 401 && code === "unauthorized") this.onUnauthorized?.();
        reject(new ApiError(request.status, code, message));
      };
      request.onerror = () => reject(new NetworkError(this.url("/library/upload")));
      request.onabort = () => reject(new DOMException("Stopped", "AbortError"));
      signal?.addEventListener("abort", () => request.abort(), { once: true });
      request.send(file);
    });
  }

  info = (signal?: AbortSignal) => this.request<ServerInfo>("GET", "/info", undefined, { signal });
  setup = (username: string, password: string) =>
    this.request<User>("POST", "/setup", { username, password });
  login = (credentials: { username?: string; password?: string }) =>
    this.request<LoginResult>("POST", "/auth/login", {
      ...credentials,
      device_name: describeBrowser(),
      platform: "web",
    });
  /** Swaps the one-time code of a single sign-on for a device token. */
  oidcToken = (code: string, code_verifier?: string) =>
    this.request<LoginResult>("POST", "/auth/oidc/token", {
      code,
      ...(code_verifier ? { code_verifier } : {}),
      device_name: describeBrowser(),
      platform: "web",
    });
  logout = () => this.request<void>("POST", "/auth/logout");
  changePassword = (current_password: string, new_password: string) =>
    this.request<void>("PUT", "/me/password", { current_password, new_password });
  devices = () => this.request<Device[]>("GET", "/devices");
  removeDevice = (id: string) => this.request<void>("DELETE", `/devices/${id}`);

  // A big library is tens of megabytes, which a slow line needs time for.
  works = () => this.request<WorkList>("GET", "/works", undefined, { timeoutMs: 120_000 });
  work = (id: string) => this.request<Work>("GET", `/works/${id}`);
  /** Administrators: change a work's details (only the fields given), or unlock it. */
  editWork = (id: string, changes: Record<string, unknown>) => this.request<Work>("PATCH", `/works/${id}`, changes);
  /** Administrators: fold other works into this one, as editions of the same book. */
  mergeWorks = (id: string, others: string[]) => this.request<Work>("POST", `/works/${id}/merge`, { work_ids: others });
  /** Administrators: books and audiobooks, and EPUBs and PDFs, that are probably the same title, the surest first. */
  pairSuggestions = () => this.request<{ suggestions: PairSuggestion[] }>("GET", "/pairs/suggestions?forms=all");
  /** Where a place in one edition is in another of the same title. */
  samePlace = (editionId: string, from: string, place: { href: string; progression: number; offset?: number; percent: number }) => {
    const query = new URLSearchParams({ from, progression: String(place.progression), percent: String(place.percent) });
    if (place.href) query.set("href", place.href);
    if (place.offset !== undefined) query.set("offset", String(place.offset));
    return this.request<SamePlace>("GET", `/editions/${editionId}/place?${query}`);
  };
  /** Administrators: these two are different books. Not suggested again, and no scan joins them. */
  refusePair = (ebookWorkId: string, audiobookWorkId: string) =>
    this.request<void>("POST", "/pairs/refuse", { ebook_work_id: ebookWorkId, audiobook_work_id: audiobookWorkId });
  /** Administrators: give a work a cover (the picture itself is the body), or go back to the file's own. */
  async setCover(id: string, picture: Blob | null): Promise<void> {
    const response = await fetch(this.url(`/works/${id}/cover`), {
      method: picture ? "PUT" : "DELETE",
      headers: { ...this.authHeaders, ...(picture ? { "Content-Type": picture.type || "application/octet-stream" } : {}) },
      body: picture ?? undefined,
    }).catch(() => {
      throw new NetworkError(this.url(`/works/${id}/cover`));
    });
    if (!response.ok) {
      let message = `The server answered ${response.status}.`;
      let code = "http_error";
      try {
        const data = await response.json();
        if (data?.error?.code) code = data.error.code;
        if (data?.error?.message) message = data.error.message;
      } catch {
        // Not our JSON.
      }
      throw new ApiError(response.status, code, message);
    }
  }
  /** Administrators: attach an edition to another work, or to a new one of its own (`null`). */
  moveEdition = (editionId: string, workId: string | null) =>
    this.request<Work>("PUT", `/editions/${editionId}/work`, { work_id: workId });
  /** Administrators: take a book's file out of the library. The server moves it aside; nothing is deleted. */
  removeEdition = (editionId: string) => this.request<{ moved_to: string; files: number }>("DELETE", `/editions/${editionId}`);
  edition = (id: string) => this.request<Edition>("GET", `/editions/${id}`);
  scanStatus = () => this.request<ScanStatus>("GET", "/library/scan");
  startScan = (force = false) => this.request<void>("POST", `/library/scan${force ? "?force=true" : ""}`);
  /** Administrators: books that cannot be used as they are. */
  problems = () => this.request<{ problems: LibraryProblem[] }>("GET", "/library/problems");
  /** Administrators: the work of lining books up with their audiobooks. */
  alignmentJobs = () => this.request<AlignmentJobs>("GET", "/alignments/jobs");
  /** Queues one pair, or every pair that has no map yet. */
  queueAlignment = (pair: { ebook_edition_id: string; audio_edition_id: string } | { missing: true }) =>
    this.request<AlignmentJobs>("POST", "/alignments/jobs", pair);
  removeAlignmentJob = (id: string) => this.request<void>("DELETE", `/alignments/jobs/${id}`);
  /** The AI service of this server, and whether this person may use it. */
  ai = () => this.request<AiAbout>("GET", "/ai");
  setAi = (draft: AiDraft) => this.request<AiAbout>("PUT", "/ai", draft);
  aiModels = (draft: AiDraft, signal?: AbortSignal) => this.request<{ models: AiModel[] }>("POST", "/ai/models", draft, { signal, timeoutMs: 40_000 });
  /** A model at home may have to be loaded first, which takes minutes. */
  testAi = (draft: AiDraft) => this.request<AiTest>("POST", "/ai/test", draft, { timeoutMs: 300_000 });
  aiBooks = () => this.request<{ books: (AiBook & { work_id?: string; title?: string })[] }>("GET", "/ai/books");
  aiUsage = () => this.request<AiUsage>("GET", "/ai/usage", undefined, { timeoutMs: 30_000 });
  aiBook = (editionId: string) => this.request<AiBookAbout>("GET", `/editions/${editionId}/ai`, undefined, { timeoutMs: 60_000 });
  prepareBook = (editionId: string) => this.request<AiBookAbout>("POST", `/editions/${editionId}/ai`, undefined, { timeoutMs: 60_000 });
  forgetBook = (editionId: string) => this.request<void>("DELETE", `/editions/${editionId}/ai`);
  aiNotes = (editionId: string) => this.request<BookNotes>("GET", `/editions/${editionId}/ai/notes`, undefined, { timeoutMs: 60_000 });
  askBook = (editionId: string, ask: AiAsk, signal?: AbortSignal) =>
    this.request<AiAnswer>("POST", `/editions/${editionId}/ai/ask`, ask, { signal, timeoutMs: 300_000 });
  /** The words inside every book; with a work, all the places in that one. */
  searchInside = (words: string, workId: string | null, signal?: AbortSignal) => {
    const query = new URLSearchParams({ q: words, ...(workId ? { work_id: workId, each: "200" } : {}) });
    return this.request<InsideResults>("GET", `/search/inside?${query}`, undefined, { signal });
  };
  fonts = () => this.request<{ fonts: OwnFont[] }>("GET", "/fonts");
  addFont = async (file: File): Promise<OwnFont> => {
    const url = this.url(`/fonts?name=${encodeURIComponent(file.name)}`);
    const response = await fetch(url, { method: "POST", headers: { ...this.authHeaders, "Content-Type": "application/octet-stream" }, body: file }).catch(() => {
      throw new NetworkError(url);
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok) {
      const tooLarge = response.status === 413 ? "The file is too large: 20 MB is the most." : `The server answered ${response.status}.`;
      throw new ApiError(response.status, answer?.error?.code ?? "http_error", answer?.error?.message ?? tooLarge);
    }
    return answer as OwnFont;
  };
  removeFont = (id: string) => this.request<void>("DELETE", `/fonts/${id}`);
  users = () => this.request<UserRow[]>("GET", "/users");
  addUser = (username: string, password: string, isAdmin: boolean) =>
    this.request<unknown>("POST", "/users", { username, password, is_admin: isAdmin });
  removeUser = (id: string) => this.request<void>("DELETE", `/users/${id}`);

  push = (
    progress: ProgressRow[],
    annotations: Annotation[] = [],
    collections: Collection[] = [],
    sessions: SessionRow[] = [],
    states: BookState[] = [],
    keepalive = false,
  ) =>
    this.request<PushResponse>(
      "POST",
      "/sync/push",
      { progress, annotations, collections, sessions, states },
      { keepalive },
    );
  stats = (from: string, today: string) =>
    this.request<ReadingStats>("GET", `/stats?from=${from}&to=${today}&today=${today}`);
  setGoals = (goals: { minutes_a_day: number | null; books_a_year: number | null }) => this.request<void>("PUT", "/stats/goals", goals);
  workStats = (workId: string) => this.request<WorkStats>("GET", `/works/${workId}/stats`);
  pull = (since: number) => this.request<PullResponse>("GET", `/sync/pull?since=${since}`);

  coverUrl(work: Work, thumb = true): string | null {
    if (!work.cover_edition_id) return null;
    const query = [thumb ? "size=thumb" : "", work.cover_version != null ? `v=${work.cover_version}` : ""].filter(Boolean).join("&");
    return this.mediaUrl(`/works/${work.id}/cover${query ? `?${query}` : ""}`);
  }

  /** Downloads a whole file, reporting progress as a fraction when known. */
  async download(path: string, onProgress?: (fraction: number) => void, signal?: AbortSignal) {
    const url = this.url(path);
    /** The whole file, once its length is known; until then, the pieces. */
    let whole: Uint8Array | null = null;
    let pieces: Uint8Array[] = [];
    let received = 0;
    let total = 0;
    let failures = 0;
    /** Which version of the file the first answer was, so a resume never joins two versions. */
    let version: string | null = null;
    for (;;) {
      const limit = deadline(STALL_TIMEOUT_MS, signal);
      try {
        // Not from the browser's cache: with no word from the server on how
        // long a file stays good, browsers guess, and hand back the old file
        // after it has changed. What is worth keeping is kept by the app.
        const response: Response = await fetch(url, {
          headers: { ...this.authHeaders, ...(received > 0 ? { Range: `bytes=${received}-`, ...(version ? { "If-Range": version } : {}) } : {}) },
          signal: limit.signal,
          cache: "no-store",
        });
        if (!response.ok) {
          if (response.status === 401) this.onUnauthorized?.();
          throw new ApiError(response.status, "http_error", `The server answered ${response.status}.`);
        }
        if (received > 0 && response.status !== 206) {
          // The server sent the file from the start again: begin again with it.
          whole = null;
          pieces = [];
          received = 0;
        }
        if (received === 0) {
          // A proxy may compress the body, so the length is only trusted when it does not.
          const length = Number(response.headers.get("Content-Length")) || 0;
          total = length;
          version = response.headers.get("ETag");
          whole = length > 0 && !response.headers.get("Content-Encoding") ? new Uint8Array(length) : null;
        }
        if (!response.body) {
          const rest = new Uint8Array(await response.arrayBuffer());
          if (whole && received + rest.length <= whole.length) whole.set(rest, received);
          else {
            if (whole) pieces = [whole.subarray(0, received)];
            whole = null;
            pieces.push(rest);
          }
          received += rest.length;
        } else {
          const reader = response.body.getReader();
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            limit.again();
            if (whole && received + value.length <= whole.length) whole.set(value, received);
            else {
              // More than promised: fall back to keeping the pieces.
              if (whole) pieces = [whole.slice(0, received)];
              whole = null;
              pieces.push(value);
            }
            received += value.length;
            if (total) onProgress?.(Math.min(1, received / total));
          }
        }
        if (whole && received < whole.length) throw new TypeError("cut short");
        break;
      } catch (error) {
        if (error instanceof ApiError) throw error;
        // Stopped by the caller, not by the clock.
        if (signal?.aborted) throw error instanceof DOMException ? error : new DOMException("Stopped", "AbortError");
        failures += 1;
        if (failures > RESUMES) throw new NetworkError(url, limit.timedOut);
        // Give a dropped connection a moment to come back, then carry on from where it stopped.
        await new Promise((resolve) => window.setTimeout(resolve, 1000 * failures));
        if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
      } finally {
        limit.done();
      }
    }
    if (whole) return whole;
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const piece of pieces) {
      bytes.set(piece, offset);
      offset += piece.length;
    }
    return bytes;
  }
  /**
   * One stretch of a file, bytes `start` to `end` inclusive, for keeping a
   * large file piece by piece. `ranged` is false when the answer was the whole
   * file instead (something between here and the server dropped the Range).
   */
  async downloadPiece(path: string, start: number, end: number, signal?: AbortSignal): Promise<{ bytes: ArrayBuffer; version: string | null; ranged: boolean }> {
    const url = this.url(path);
    for (let failures = 0; ; ) {
      const limit = deadline(STALL_TIMEOUT_MS, signal);
      try {
        const response = await fetch(url, {
          headers: { ...this.authHeaders, Range: `bytes=${start}-${end}` },
          signal: limit.signal,
          cache: "no-store",
        });
        if (!response.ok) {
          if (response.status === 401) this.onUnauthorized?.();
          throw new ApiError(response.status, "http_error", `The server answered ${response.status}.`);
        }
        const bytes = await response.arrayBuffer();
        const ranged = response.status === 206;
        if (ranged && bytes.byteLength !== end - start + 1) throw new TypeError("cut short");
        return { bytes, version: response.headers.get("ETag") ?? response.headers.get("Last-Modified"), ranged };
      } catch (error) {
        if (error instanceof ApiError) throw error;
        if (signal?.aborted) throw error instanceof DOMException ? error : new DOMException("Stopped", "AbortError");
        failures += 1;
        if (failures > RESUMES) throw new NetworkError(url, limit.timedOut);
        await new Promise((resolve) => window.setTimeout(resolve, 1000 * failures));
        if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
      } finally {
        limit.done();
      }
    }
  }
}

/** A device name for the server's device list, such as "Safari on Mac". */
export function describeBrowser(ua = navigator.userAgent): string {
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Browser";
  const system = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Mac OS X/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /Linux/.test(ua)
              ? "Linux"
              : "";
  return system ? `${browser} on ${system}` : browser;
}
