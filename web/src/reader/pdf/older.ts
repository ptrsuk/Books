/**
 * PDF.js's "legacy" build stands in for most of what an older browser lacks,
 * but not for `Promise.withResolvers` (Safari before 17.4, Firefox before 121).
 * This is loaded before PDF.js, in the page and in its worker.
 */
type Resolvers<T> = { promise: Promise<T>; resolve: (value: T | PromiseLike<T>) => void; reject: (reason?: unknown) => void };

const promise = Promise as unknown as { withResolvers?: <T>() => Resolvers<T> };
if (typeof promise.withResolvers !== "function") {
  promise.withResolvers = function withResolvers<T>(this: PromiseConstructor): Resolvers<T> {
    let resolve!: Resolvers<T>["resolve"];
    let reject!: Resolvers<T>["reject"];
    const made = new this<T>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise: made, resolve, reject };
  };
}

export {};
