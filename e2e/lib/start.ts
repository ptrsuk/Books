import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeLibrary } from "./library";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "..", "..");

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer();
    probe.once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === "object" ? done(address.port) : fail(new Error("no port"))));
    });
  });
}

/**
 * Starts a real server on a fresh library and database, serving the built
 * web reader, with every optional protocol turned on. Returns the function
 * that stops it.
 */
export default async function start(): Promise<() => Promise<void>> {
  const binary = resolve(process.env.BOOKS_SERVER_BIN ?? join(repo, "server/target/debug/books-server"));
  const web = resolve(process.env.BOOKS_WEB_DIR ?? join(repo, "web/dist"));
  if (!existsSync(binary)) throw new Error(`No server at ${binary}. Run "cargo build" in server/ first.`);
  if (!existsSync(join(web, "index.html"))) throw new Error(`No web reader at ${web}. Run "npx vite build" in web/ first.`);

  const run = join(here, "..", ".run");
  rmSync(run, { recursive: true, force: true });
  mkdirSync(join(run, "config"), { recursive: true });
  writeLibrary(join(run, "library"), join(here, "..", "fixtures"));

  const port = await freePort();
  const log = openSync(join(run, "server.log"), "w");
  const server = spawn(binary, [], {
    env: {
      PATH: process.env.PATH ?? "",
      PORT: String(port),
      BIND_ADDRESS: "127.0.0.1",
      CONFIG_DIR: join(run, "config"),
      LIBRARY_DIRS: join(run, "library"),
      WEB_DIR: web,
      OPDS_ENABLED: "true",
      KOSYNC_ENABLED: "true",
      ...(process.env.PDFIUM_LIB_PATH ? { PDFIUM_LIB_PATH: process.env.PDFIUM_LIB_PATH } : {}),
    },
    stdio: ["ignore", log, log],
  });
  const stopped = new Promise<void>((done) => server.once("exit", () => done()));

  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`The server stopped at once; see ${join(run, "server.log")}`);
    try {
      const info = await fetch(`${url}/api/info`);
      if (info.ok) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) throw new Error("The server did not answer within 30 seconds");
    await new Promise((wait) => setTimeout(wait, 200));
  }
  process.env.BOOKS_URL = url;
  process.env.BOOKS_LIBRARY = join(run, "library");

  return async () => {
    server.kill("SIGTERM");
    await stopped;
  };
}
