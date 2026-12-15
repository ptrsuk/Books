import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError, NetworkError } from "./client";

const bytes = (from: number, to: number) => Uint8Array.from({ length: to - from }, (_, index) => (from + index) % 251);

/** A body that gives its pieces and then, if asked, breaks as a dropped connection does. */
function body(pieces: Uint8Array[], breaks = false): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at < pieces.length) controller.enqueue(pieces[at++]!);
      else if (breaks) controller.error(new TypeError("network error"));
      else controller.close();
    },
  });
}

const answer = (status: number, stream: ReadableStream<Uint8Array> | null, headers: Record<string, string> = {}) =>
  new Response(stream, { status, headers });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("download", () => {
  it("returns the file and reports how far it has got", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, body([bytes(0, 40), bytes(40, 100)]), { "Content-Length": "100" })));
    const seen: number[] = [];
    const file = await new Api("http://nas", "t").download("/editions/1/file", (fraction) => seen.push(fraction));
    expect(file).toEqual(bytes(0, 100));
    expect(seen).toEqual([0.4, 1]);
  });

  it("carries on from where a dropped connection stopped, and only if the file is the same one", async () => {
    vi.useFakeTimers();
    const fetched = vi
      .fn()
      .mockResolvedValueOnce(answer(200, body([bytes(0, 30)], true), { "Content-Length": "100", ETag: '"v1"' }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(answer(206, body([bytes(30, 100)]), { "Content-Length": "70" }));
    vi.stubGlobal("fetch", fetched);
    const pending = new Api("http://nas", "t").download("/editions/1/file");
    await vi.runAllTimersAsync();
    expect(await pending).toEqual(bytes(0, 100));
    expect(fetched.mock.calls[0]![1].headers.Range).toBeUndefined();
    expect(fetched.mock.calls[2]![1].headers).toMatchObject({ Range: "bytes=30-", "If-Range": '"v1"' });
  });

  it("starts again when the server sends the whole file instead of the rest", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(answer(200, body([bytes(0, 30)], true), { "Content-Length": "100" }))
        .mockResolvedValueOnce(answer(200, body([bytes(100, 160)]), { "Content-Length": "60" })),
    );
    const pending = new Api("http://nas", "t").download("/editions/1/file");
    await vi.runAllTimersAsync();
    expect(await pending).toEqual(bytes(100, 160));
  });

  it("works without a length, as behind a proxy that compresses", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(200, body([bytes(0, 10), bytes(10, 25)]))));
    expect(await new Api("http://nas", "t").download("/x")).toEqual(bytes(0, 25));
  });

  it("gives up after a few tries with an error that says the server went quiet", async () => {
    vi.useFakeTimers();
    const fetched = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", fetched);
    const pending = new Api("http://nas", "t").download("/x").catch((error) => error);
    await vi.runAllTimersAsync();
    expect(await pending).toBeInstanceOf(NetworkError);
    expect(fetched).toHaveBeenCalledTimes(5);
  });

  it("does not retry what the server refused", async () => {
    const fetched = vi.fn(async () => answer(404, null));
    vi.stubGlobal("fetch", fetched);
    await expect(new Api("http://nas", "t").download("/x")).rejects.toBeInstanceOf(ApiError);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it("stops at once when cancelled", async () => {
    const control = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError"))))),
    );
    const pending = new Api("http://nas", "t").download("/x", undefined, control.signal);
    control.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("request", () => {
  it("gives up on a server that never answers, and says it timed out", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError"))))),
    );
    const pending = new Api("http://nas").info().catch((error) => error);
    await vi.advanceTimersByTimeAsync(21_000);
    const error = await pending;
    expect(error).toBeInstanceOf(NetworkError);
    expect((error as NetworkError).timedOut).toBe(true);
  });

  it("leaves a caller's own cancelling as a cancel, not a failure", async () => {
    const control = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError"))))),
    );
    const pending = new Api("http://nas").info(control.signal);
    control.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  });
});
