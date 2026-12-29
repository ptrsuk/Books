// Earmark server: the built-in admin page.
// Plain JavaScript, no dependencies. All text is inserted with textContent.
"use strict";

// The page lives at <base>/admin/ and the API at <base>/api/.
const api = new URL("../api/", document.baseURI).pathname;
const $ = (id) => document.getElementById(id);
let token = localStorage.getItem("books.token");
// Signed in to the reader on this address already? Then no second sign-in.
let borrowed = false;
if (!token && !sessionStorage.getItem("books.admin-signed-out")) {
  try {
    const session = JSON.parse(localStorage.getItem("books.session") || "null")?.session;
    const base = new URL("..", document.baseURI).href.replace(/\/$/, "");
    if (session?.token && String(session.serverUrl || "").replace(/\/$/, "") === base) {
      token = session.token;
      borrowed = true;
    }
  } catch (_) { /* not signed in to the reader */ }
}
let me = null;
let scanTimer = null;

function show(id, visible) {
  $(id).hidden = !visible;
}

function say(text, isError) {
  const el = $("message");
  el.textContent = text || "";
  el.hidden = !text;
  el.classList.toggle("error", Boolean(isError));
}

async function call(method, path, body, raw) {
  const headers = {};
  if (token) headers.Authorization = "Bearer " + token;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(api + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    let message = response.statusText;
    let code = "";
    try {
      const error = (await response.json()).error;
      message = error.message;
      code = error.code;
    } catch (_) { /* not JSON */ }
    // "unauthorized" means the token is no longer valid; a wrong password
    // (bad_credentials) is also a 401 but must not sign the user out.
    if (code === "unauthorized" && token) {
      signedOut();
      throw new Error("Please sign in again.");
    }
    throw new Error(message);
  }
  if (raw) return response;
  return response.status === 204 || response.status === 202 ? null : response.json();
}

function attempt(action) {
  return async (event) => {
    if (event) event.preventDefault();
    say("");
    try {
      await action(event);
    } catch (error) {
      say(error.message, true);
    }
  };
}

function formData(form) {
  const data = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    if (el.type === "checkbox") data[el.name] = el.checked;
    else if (el.value !== "") data[el.name] = el.value;
  }
  return data;
}

function when(ms) {
  return ms ? new Date(ms).toLocaleString() : "never";
}

function cell(row, text) {
  const td = row.insertCell();
  td.textContent = text;
  return td;
}

function actionButton(label, action) {
  const button = document.createElement("button");
  button.className = "danger";
  button.textContent = label;
  button.addEventListener("click", attempt(action));
  return button;
}

// ------------------------------------------------------------------ session

function signedOut() {
  token = null;
  me = null;
  borrowed = false;
  sessionStorage.setItem("books.admin-signed-out", "1");
  localStorage.removeItem("books.token");
  clearTimeout(scanTimer);
  start();
}

async function signIn(body) {
  const result = await call("POST", "auth/login", { ...body, device_name: "Admin page", platform: "web" });
  token = result.token;
  borrowed = false;
  localStorage.setItem("books.token", token);
  sessionStorage.removeItem("books.admin-signed-out");
  await start();
}

async function start() {
  const info = await call("GET", "info");
  $("version").textContent = "books-server " + info.version;
  show("setup", false);
  show("login", false);
  show("app", false);
  show("sign-out", false);
  $("who").textContent = "";

  if (info.needs_setup) {
    show("setup", true);
    // A trusted proxy may be able to create the first account by itself.
    show("login", info.auth.trusted_header);
    show("login-form", false);
    show("proxy-login", info.auth.trusted_header);
    showOidc(info);
    return;
  }
  show("login-form", true);
  if (token) {
    try {
      me = await call("GET", "me");
    } catch (_) {
      return; // signedOut() restarted us
    }
    $("who").textContent = me.display_name;
    show("sign-out", true);
    show("app", true);
    show("users-section", me.is_admin);
    show("scan", me.is_admin);
    show("scan-force", me.is_admin);
    show("align-section", me.is_admin);
    show("backup-section", me.is_admin);
    // With single sign-on or a proxy that names the user, an account needs
    // no password of its own.
    const passwordOptional = Boolean(info.auth.oidc) || info.auth.trusted_header;
    const newPassword = $("user-form").elements.password;
    newPassword.required = !passwordOptional;
    newPassword.placeholder = passwordOptional ? "Password (optional)" : "Password";
    show("upload-form", me.is_admin && info.uploads);
    await Promise.all([loadLibrary(), loadScan(), loadDevices(), me.is_admin ? loadUsers() : null,
      me.is_admin ? loadAlignJobs() : null, me.is_admin ? loadProblems() : null]);
    return;
  }
  show("login", true);
  show("proxy-login", info.auth.trusted_header);
  showOidc(info);
}

// Single sign-on: the server sends the browser to the provider and back to
// this page with a one-time code, which is swapped for a token here.
function showOidc(info) {
  const oidc = info.auth.oidc;
  show("oidc-login", Boolean(oidc));
  if (oidc) {
    show("login", true);
    $("oidc-login").textContent = "Sign in with " + oidc.name;
  }
}

function startOidc() {
  const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
  sessionStorage.setItem("books.oidc-state", state);
  location.assign(api + "auth/oidc/start?return_to=" + encodeURIComponent(location.pathname) +
    "&state=" + encodeURIComponent(state));
}

async function finishOidc() {
  const params = new URLSearchParams(location.search);
  if (!params.has("code") && !params.has("error")) return;
  const expected = sessionStorage.getItem("books.oidc-state");
  sessionStorage.removeItem("books.oidc-state");
  history.replaceState(null, "", location.pathname);
  if (params.has("error")) {
    throw new Error(params.get("error_description") || "The sign-in was not completed.");
  }
  if (!expected || params.get("state") !== expected) {
    throw new Error("That sign-in was not started from this page. Please try again.");
  }
  const result = await call("POST", "auth/oidc/token",
    { code: params.get("code"), device_name: "Admin page", platform: "web" });
  token = result.token;
  localStorage.setItem("books.token", token);
}

// ------------------------------------------------------------------ library

async function loadCover(img, workId) {
  try {
    const response = await call("GET", "works/" + workId + "/cover?size=thumb", undefined, true);
    img.src = URL.createObjectURL(await response.blob());
  } catch (_) { /* leave the placeholder */ }
}

const coverObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    coverObserver.unobserve(entry.target);
    loadCover(entry.target, entry.target.dataset.work);
  }
});

async function loadLibrary() {
  const q = $("search").value.trim();
  const list = await call("GET", "works?limit=200" + (q ? "&q=" + encodeURIComponent(q) : ""));
  $("library-count").textContent =
    list.total === 0
      ? (q ? "Nothing matches." : "No books found yet. Put files in the library folder and scan.")
      : list.total + (list.total === 1 ? " title" : " titles") +
        (list.total > list.works.length ? ", showing the first " + list.works.length : "");
  const ul = $("works");
  ul.replaceChildren();
  for (const work of list.works) {
    const li = document.createElement("li");
    let cover;
    if (work.cover_edition_id) {
      cover = document.createElement("img");
      cover.alt = "";
      cover.dataset.work = work.id;
      coverObserver.observe(cover);
    } else {
      cover = document.createElement("div");
      cover.className = "nocover";
    }
    const text = document.createElement("div");
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = work.title;
    for (const edition of work.editions) {
      const badge = document.createElement("span");
      badge.className = "badge";
      badge.textContent = edition.kind + (edition.problem ? ": " + problemWords(edition.problem, edition.locked) : "");
      if (edition.problem) badge.classList.add("bad");
      title.append(badge);
    }
    const sub = document.createElement("div");
    sub.className = "muted";
    const series = work.series
      ? work.series + (work.series_index != null ? " #" + work.series_index : "")
      : "";
    sub.textContent = [work.authors.join(", "), series].filter(Boolean).join(" · ");
    text.append(title, sub);
    li.append(cover, text);
    ul.append(li);
  }
}

function problemWords(problem, locked) {
  if (locked) return "copy-protected (DRM), so it cannot be opened";
  return { unreadable: "cannot be opened", damaged: "some parts cannot be played" }[problem] || problem;
}

async function loadProblems() {
  const { problems } = await call("GET", "library/problems");
  show("problems-box", problems.length > 0);
  const body = $("problems");
  body.replaceChildren();
  for (const problem of problems) {
    const row = body.insertRow();
    cell(row, problem.title);
    cell(row, problem.kind + ": " + problemWords(problem.problem, problem.locked));
    cell(row, problem.path).className = "path";
  }
}

async function loadScan() {
  clearTimeout(scanTimer);
  const status = await call("GET", "library/scan");
  let text;
  if (status.running) {
    text = "Scanning…";
  } else if (status.last_error) {
    text = "Last scan failed: " + status.last_error;
  } else if (status.last_summary) {
    const s = status.last_summary;
    text = "Last scan " + when(status.last_finished_at) + ": " + s.found + " found, " + s.added +
      " added, " + s.updated + " updated, " + s.missing + " missing" +
      (s.paired ? ", " + s.paired + " audiobooks joined to their ebooks" : "") +
      (s.errors ? ", " + s.errors + " errors (see the server log)" : "") + ".";
  } else {
    text = "Not scanned yet.";
  }
  $("scan-status").textContent = text;
  $("scan").disabled = status.running;
  $("scan-force").disabled = status.running;
  if (status.running) {
    scanTimer = setTimeout(attempt(async () => {
      await loadScan();
      const now = await call("GET", "library/scan");
      if (!now.running) {
        await loadLibrary();
        if (me && me.is_admin) await loadProblems();
      }
    }), 1500);
  }
}

async function scan(force) {
  await call("POST", "library/scan" + (force ? "?force=true" : ""));
  $("scan-status").textContent = "Scanning…";
  scanTimer = setTimeout(attempt(async () => {
    await loadScan();
    await loadLibrary();
  }), 1200);
}

// --------------------------------------------------------- devices and users

let alignTimer = null;

async function loadAlignJobs() {
  clearTimeout(alignTimer);
  const { jobs } = await call("GET", "alignments/jobs");
  const body = $("align-jobs");
  body.textContent = "";
  const open = jobs.filter((j) => j.status === "queued" || j.status === "running");
  $("align-status").textContent = jobs.length
    ? open.length + " waiting or running, " + (jobs.length - open.length) + " finished."
    : "Nothing has been lined up yet.";
  for (const job of jobs.slice(0, 20)) {
    const row = body.insertRow();
    const states = { queued: "Waiting", running: "Running", done: "Done", failed: "Failed" };
    cell(row, job.title || "A book that is no longer in the library");
    cell(row, states[job.status] + (job.status === "running" ? " " + Math.round(job.progress * 100) + "%" : ""));
    cell(row, job.message || "");
    cell(row, when(job.finished_at || job.started_at || job.created_at));
    row.insertCell().append(actionButton("Remove", async () => {
      await call("DELETE", "alignments/jobs/" + job.id);
      await loadAlignJobs();
    }));
  }
  if (open.length) alignTimer = setTimeout(attempt(loadAlignJobs), 5000);
}

async function loadDevices() {
  const devices = await call("GET", "devices");
  const body = $("devices");
  body.replaceChildren();
  for (const device of devices) {
    const row = body.insertRow();
    cell(row, device.name + (device.current ? " (this one)" : ""));
    cell(row, { ios: "iPhone or iPad", macos: "Mac", web: "Browser", koreader: "KOReader" }[device.platform] ||
      device.platform || "").className = "muted";
    cell(row, "signed in " + when(device.created_at) + ", last seen " + when(device.last_seen_at)).className = "muted";
    const actions = cell(row, "");
    if (!device.current) {
      actions.append(actionButton("Sign out", async () => {
        await call("DELETE", "devices/" + device.id);
        await loadDevices();
      }));
    }
  }
  show("devices-others", devices.length > 1);
}

async function loadUsers() {
  const users = await call("GET", "users");
  const body = $("users");
  body.replaceChildren();
  for (const user of users) {
    const row = body.insertRow();
    cell(row, user.username);
    cell(row, user.is_admin ? "administrator" : "").className = "muted";
    const actions = cell(row, "");
    if (user.id !== me.id) {
      actions.append(actionButton("Delete", async () => {
        if (!confirm("Delete " + user.username + " and all their progress?")) return;
        await call("DELETE", "users/" + user.id);
        await loadUsers();
      }));
    }
  }
}

// ------------------------------------------------------------------- wiring

$("setup-form").addEventListener("submit", attempt(async (event) => {
  const data = formData(event.target);
  await call("POST", "setup", data);
  await signIn(data);
}));

$("login-form").addEventListener("submit", attempt(async (event) => {
  await signIn(formData(event.target));
  event.target.reset();
}));

$("proxy-login").addEventListener("click", attempt(() => signIn({})));
$("oidc-login").addEventListener("click", attempt(startOidc));

$("sign-out").addEventListener("click", attempt(async () => {
  try {
    // A sign-in shared with the reader stays valid for the reader.
    if (!borrowed) await call("POST", "auth/logout");
  } finally {
    signedOut();
  }
}));

$("devices-others").addEventListener("click", attempt(async () => {
  if (!confirm("Sign out every other app and browser on your account?")) return;
  const devices = await call("GET", "devices");
  for (const device of devices) {
    if (!device.current) await call("DELETE", "devices/" + device.id);
  }
  await loadDevices();
}));

$("scan").addEventListener("click", attempt(() => scan(false)));
$("scan-force").addEventListener("click", attempt(() => scan(true)));
$("align-missing").addEventListener("click", attempt(async () => {
  const { jobs } = await call("POST", "alignments/jobs", { missing: true });
  say(jobs.length ? jobs.length + " queued for the aligner." : "Nothing to do: no book with an audiobook is waiting.");
  await loadAlignJobs();
}));

$("upload-form").addEventListener("submit", attempt(async (event) => {
  const form = event.target;
  const folder = form.elements.folder.value.trim().replace(/^\/+|\/+$/g, "");
  const files = [...form.elements.files.files];
  const button = form.querySelector("button");
  button.disabled = true;
  try {
    let done = 0;
    for (const file of files) {
      say("Uploading " + file.name + " (" + (done + 1) + " of " + files.length + ")…");
      const path = (folder ? folder + "/" : "") + file.name;
      const response = await fetch(api + "library/upload?path=" + encodeURIComponent(path), {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/octet-stream" },
        body: file,
      });
      if (!response.ok) {
        let message = response.statusText;
        try {
          message = (await response.json()).error.message;
        } catch (_) { /* not JSON */ }
        throw new Error(file.name + ": " + message);
      }
      done += 1;
    }
    form.reset();
    say(done + (done === 1 ? " file" : " files") + " uploaded. Scanning…");
    scanTimer = setTimeout(attempt(async () => {
      await loadScan();
      await loadLibrary();
    }), 2500);
  } finally {
    button.disabled = false;
  }
}));

let searchTimer = null;
$("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(attempt(loadLibrary), 250);
});

$("backup-download").addEventListener("click", attempt(async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await call("GET", "backup", undefined, true);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = "books-backup-" + new Date().toISOString().slice(0, 10) + ".db";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  } finally {
    button.disabled = false;
  }
}));

$("user-form").addEventListener("submit", attempt(async (event) => {
  await call("POST", "users", formData(event.target));
  event.target.reset();
  await loadUsers();
}));

$("password-form").addEventListener("submit", attempt(async (event) => {
  await call("PUT", "me/password", formData(event.target));
  event.target.reset();
  say("Password changed.");
  await loadDevices();
}));

attempt(async () => {
  let failure = null;
  try {
    await finishOidc();
  } catch (error) {
    failure = error;
  }
  await start();
  if (failure) throw failure;
})();
