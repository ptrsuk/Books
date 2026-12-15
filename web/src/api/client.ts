import type {
  Annotation,
  BookState,
  Collection,
  Device,
  Edition,
  LoginResult,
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
  constructor(readonly url: string) {
    super("The server could not be reached.");
    this.name = "NetworkError";
  }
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
    init: { signal?: AbortSignal; keepalive?: boolean } = {},
  ): Promise<T> {
    const url = this.url(path);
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

  works = () => this.request<WorkList>("GET", "/works");
  work = (id: string) => this.request<Work>("GET", `/works/${id}`);
  /** Administrators: change a work's details (only the fields given), or unlock it. */
  editWork = (id: string, changes: Record<string, unknown>) => this.request<Work>("PATCH", `/works/${id}`, changes);
  /** Administrators: fold other works into this one, as editions of the same book. */
  mergeWorks = (id: string, others: string[]) => this.request<Work>("POST", `/works/${id}/merge`, { work_ids: others });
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
  edition = (id: string) => this.request<Edition>("GET", `/editions/${id}`);
  scanStatus = () => this.request<ScanStatus>("GET", "/library/scan");
  startScan = (force = false) => this.request<void>("POST", `/library/scan${force ? "?force=true" : ""}`);
  /** Administrators: books that cannot be used as they are. */
  problems = () => this.request<{ problems: LibraryProblem[] }>("GET", "/library/problems");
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
    let response: Response;
    try {
      // Not from the browser's cache: with no word from the server on how
      // long a file stays good, browsers guess, and hand back the old file
      // after it has changed. What is worth keeping is kept by the app.
      response = await fetch(url, { headers: this.authHeaders, signal, cache: "no-store" });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") throw error;
      throw new NetworkError(url);
    }
    if (!response.ok) {
      if (response.status === 401) this.onUnauthorized?.();
      throw new ApiError(response.status, "http_error", `The server answered ${response.status}.`);
    }
    const total = Number(response.headers.get("Content-Length")) || 0;
    if (!response.body) return new Uint8Array(await response.arrayBuffer());
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.length;
      // A proxy may compress the body, so the length is only a guide.
      if (total) onProgress?.(Math.min(1, received / total));
    }
    const bytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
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
