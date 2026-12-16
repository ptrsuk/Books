import { expect, test } from "vitest";

test("an older browser is given Promise.withResolvers before PDF.js loads", async () => {
  type Made = { promise: Promise<number>; resolve: (value: number) => void; reject: (reason: unknown) => void };
  const promise = Promise as unknown as { withResolvers?: () => Made };
  const real = promise.withResolvers;
  delete promise.withResolvers;
  try {
    await import("./older");
    const made = promise.withResolvers!();
    made.resolve(7);
    await expect(made.promise).resolves.toBe(7);
    const failed = promise.withResolvers!();
    failed.reject(new Error("no"));
    await expect(failed.promise).rejects.toThrow("no");
  } finally {
    if (real) promise.withResolvers = real;
  }
});
