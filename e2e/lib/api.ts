// A small client for the server's own API, standing in for "another device".

export const ADMIN = { username: "admin", password: "correct horse battery" };

export function baseUrl(): string {
  const url = process.env.BOOKS_URL;
  if (!url) throw new Error("The server was not started");
  return url;
}

export class Device {
  constructor(
    readonly token: string,
    readonly name: string,
  ) {}

  static async signIn(name: string): Promise<Device> {
    const reply = await fetch(`${baseUrl()}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...ADMIN, device_name: name, platform: "test" }),
    });
    if (!reply.ok) throw new Error(`sign-in failed: ${reply.status} ${await reply.text()}`);
    return new Device(((await reply.json()) as { token: string }).token, name);
  }

  async request(method: string, path: string, body?: unknown): Promise<any> {
    const reply = await fetch(`${baseUrl()}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!reply.ok) throw new Error(`${method} ${path}: ${reply.status} ${await reply.text()}`);
    return reply.status === 204 ? null : reply.json();
  }

  get(path: string) {
    return this.request("GET", path);
  }

  /** Everything this account has synced. */
  pull() {
    return this.get("/api/sync/pull?since=0");
  }

  async progressOf(editionId: string): Promise<any | undefined> {
    const pulled = await this.pull();
    return pulled.progress.find((row: any) => row.edition_id === editionId);
  }

  push(body: unknown) {
    return this.request("POST", "/api/sync/push", body);
  }
}

/** The editions of the library by kind, with the title of each one's work. */
export async function editions(device: Device): Promise<Record<string, { id: string; workId: string; title: string }>> {
  const out: Record<string, { id: string; workId: string; title: string }> = {};
  const works = await device.get("/api/works");
  for (const work of works.works ?? works) {
    for (const edition of work.editions) out[edition.kind] = { id: edition.id, workId: work.id, title: work.title };
  }
  return out;
}

/** A request as KOReader makes it. */
export async function koreader(method: string, path: string, key: string, body?: unknown): Promise<Response> {
  return fetch(`${baseUrl()}/kosync${path}`, {
    method,
    headers: {
      accept: "application/vnd.koreader.v1+json",
      "x-auth-user": ADMIN.username,
      "x-auth-key": key,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
