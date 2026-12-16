import type { FullConfig } from "@playwright/test";

/** What make-library.mjs writes: five everyday titles and five awkward ones. */
const TITLES = 10;

/** Waits until the server has finished reading the test library. */
export default async function globalSetup(config: FullConfig) {
  const base = config.projects[0]!.use.baseURL!;
  const login = await fetch(new URL("api/auth/login", base), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "reader", password: "correct-horse", device_name: "e2e setup" }),
  });
  if (!login.ok) throw new Error(`Could not sign in to the test server: ${login.status} ${await login.text()}`);
  const { token } = (await login.json()) as { token: string };
  const headers = { authorization: `Bearer ${token}` };
  // One account per browser set-up, so none sees what another left behind.
  for (const project of config.projects) {
    const made = await fetch(new URL("api/users", base), {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ username: `reader-${project.name}`, password: "correct-horse" }),
    });
    if (!made.ok && made.status !== 409) throw new Error(`Could not create the test account for ${project.name}: ${made.status}`);
  }
  await fetch(new URL("api/library/scan", base), { method: "POST", headers });
  const deadline = Date.now() + 60_000;
  for (;;) {
    const works = (await (await fetch(new URL("api/works", base), { headers })).json()) as { works?: unknown[] };
    const count = Array.isArray(works) ? works.length : (works.works?.length ?? 0);
    if (count >= TITLES) return;
    if (Date.now() > deadline) throw new Error(`The test library was not indexed in time (${count} of ${TITLES} titles).`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
