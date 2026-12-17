import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { Edition, Work } from "../api/types";
import { getApi } from "../session";
import { navigate } from "../router";
import { getOffline } from "../offline";
import { showToast } from "../ui/toasts";
import { cachedWorks, kindLabel, refreshLibrary } from "./data";

/** What the form sends for a work: only the fields that were changed. */
export function changesFor(
  work: Work,
  form: { title: string; authors: string; series: string; seriesIndex: string; description: string; language: string },
): Record<string, unknown> | string {
  const title = form.title.trim();
  if (!title) return "A book needs a title.";
  const authors = form.authors
    .split(/[,;\n]/)
    .map((name) => name.trim())
    .filter(Boolean);
  const series = form.series.trim() || null;
  const text = form.seriesIndex.trim().replace(",", ".");
  const seriesIndex = series && text ? Number(text) : null;
  if (seriesIndex !== null && (!Number.isFinite(seriesIndex) || seriesIndex < 0)) return "The number in the series must be a number, such as 2 or 2.5.";
  const description = form.description.trim() || null;
  const language = form.language.trim() || null;
  const changes: Record<string, unknown> = {};
  if (title !== work.title) changes.title = title;
  if (authors.join("\n") !== work.authors.join("\n")) changes.authors = authors;
  if (series !== (work.series ?? null)) changes.series = series;
  if (seriesIndex !== (work.series_index ?? null)) changes.series_index = seriesIndex;
  if (description !== (work.description ?? null)) changes.description = description;
  if (language !== (work.language ?? null)) changes.language = language;
  return changes;
}

const failed = (title: string) => (error: unknown) =>
  showToast({ title, detail: error instanceof Error ? error.message : undefined });

/** An administrator's form for a book's details, and for joining or splitting its editions. */
export function EditDetails({ work, onDone }: { work: Work; onDone: () => void }) {
  const [form, setForm] = useState({
    title: work.title,
    authors: work.authors.join(", "),
    series: work.series ?? "",
    seriesIndex: work.series_index != null ? String(work.series_index) : "",
    description: work.description ?? "",
    language: work.language ?? "",
  });
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const set = (field: keyof typeof form) => (event: { target: { value: string } }) =>
    setForm((now) => ({ ...now, [field]: event.target.value }));

  const run = async (work: () => Promise<unknown>, wrong: string) => {
    setBusy(true);
    try {
      await work();
      await refreshLibrary();
      return true;
    } catch (error) {
      failed(wrong)(error);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const changes = changesFor(work, form);
    if (typeof changes === "string") return setProblem(changes);
    setProblem("");
    if (Object.keys(changes).length === 0) return onDone();
    if (await run(() => getApi().editWork(work.id, changes), "The details were not saved")) onDone();
  };

  // Other books this one could be the same as: by what is typed, or else by a like title.
  const others = useMemo(() => {
    const wanted = query.trim().toLowerCase();
    const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    const own = plain(work.title).split(" ")[0] ?? "";
    return cachedWorks()
      .filter((other) => other.id !== work.id)
      .filter((other) =>
        wanted
          ? [other.title, ...other.authors].some((text) => text.toLowerCase().includes(wanted))
          : own.length > 2 && plain(other.title).includes(own),
      )
      .slice(0, 6);
  }, [query, work]);

  const mergeInto = async (target: Work) => {
    const moved = await run(async () => {
      await getApi().mergeWorks(target.id, [work.id]);
    }, "The books were not joined");
    if (moved) {
      showToast({ title: "Joined", detail: `Now part of “${target.title}”.` });
      navigate({ name: "work", workId: target.id }, { replace: true });
    }
  };
  // Taking a book out is offered where adding one is: the server needs to be allowed to change the library folder.
  const [removable, setRemovable] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    getApi()
      .info()
      .then((info) => alive && setRemovable(info.uploads === true))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const remove = async (edition: Edition) => {
    let where = "";
    const done = await run(async () => {
      where = (await getApi().removeEdition(edition.id)).moved_to;
    }, "It was not removed");
    setRemoving(null);
    if (!done) return;
    // A copy kept on this device would otherwise stay with no book to show it under.
    void getOffline().remove(edition.id).catch(() => {});
    showToast({
      title: "Removed from the library",
      detail: `Nothing was deleted: the file is in "${where}" in the library folder. Moving it back returns the book, with its place and notes.`,
    });
    onDone();
  };

  const split = async (edition: Edition) => {
    if (await run(() => getApi().moveEdition(edition.id, null), "It was not split off")) {
      showToast({ title: "Split off", detail: `The ${kindLabel[edition.kind].toLowerCase()} is now a book of its own.` });
      onDone();
    }
  };

  return (
    <div className="edit-details">
      <h2>Edit details</h2>
      <form onSubmit={(event) => void save(event)}>
        <label>
          <span>Title</span>
          <input type="text" value={form.title} onChange={set("title")} required />
        </label>
        <label>
          <span>Authors, with commas between them</span>
          <input type="text" value={form.authors} onChange={set("authors")} />
        </label>
        <div className="pair">
          <label>
            <span>Series</span>
            <input type="text" value={form.series} onChange={set("series")} />
          </label>
          <label>
            <span>Number in the series</span>
            <input type="text" inputMode="decimal" value={form.seriesIndex} onChange={set("seriesIndex")} disabled={!form.series.trim()} />
          </label>
        </div>
        <label>
          <span>Description</span>
          <textarea rows={5} value={form.description} onChange={set("description")} />
        </label>
        <label>
          <span>Language code, such as en</span>
          <input type="text" value={form.language} onChange={set("language")} maxLength={12} />
        </label>
        <p className="edit-problem" role="alert">
          {problem}
        </p>
        <div className="edit-actions">
          {work.locked && (
            <button
              type="button"
              className="button small"
              disabled={busy}
              title="Scans will fill the details in from the files again"
              onClick={() => void run(() => getApi().editWork(work.id, { locked: false }), "It could not be handed back").then((ok) => ok && onDone())}
            >
              Use the files' own details
            </button>
          )}
          <span className="grow" />
          <button type="button" className="button" disabled={busy} onClick={onDone}>
            Cancel
          </button>
          <button type="submit" className="button primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>

      <section aria-label="Cover">
        <h3>Cover</h3>
        <div className="edit-actions">
          <label className="button small edit-file">
            Choose a picture
            <input
              className="visually-hidden"
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              disabled={busy}
              onChange={(event) => {
                const picture = event.target.files?.[0];
                event.target.value = "";
                if (!picture) return;
                if (picture.size > 20e6) return showToast({ title: "That picture is too big", detail: "A cover can be up to 20 MB." });
                void run(() => getApi().setCover(work.id, picture), "The cover was not changed").then(
                  (ok) => ok && showToast({ title: "Cover changed" }),
                );
              }}
            />
          </label>
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={() =>
              void run(() => getApi().setCover(work.id, null), "The cover was not put back").then(
                (ok) => ok && showToast({ title: "Using the file's own cover", detail: "It shows once the server has read the file again." }),
              )
            }
          >
            Use the file's own cover
          </button>
        </div>
      </section>

      {work.editions.length > 1 && (
        <section aria-label="Editions">
          <h3>Editions kept together as this book</h3>
          <ul className="edit-rows">
            {work.editions.map((edition) => (
              <li key={edition.id}>
                <span>{kindLabel[edition.kind]}</span>
                <button className="button small" disabled={busy} onClick={() => void split(edition)}>
                  Make it a separate book
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {removable && (
        <section aria-label="Remove from library">
          <h3>Remove from the library</h3>
          <p className="edit-hint">
            The file is moved to the server's removed folder, not deleted. Places, highlights and notes are kept, and the book returns with them if the file
            is moved back.
          </p>
          <ul className="edit-rows">
            {work.editions.map((edition) => (
              <li key={edition.id}>
                <span>{kindLabel[edition.kind]}</span>
                {removing === edition.id ? (
                  <span className="edit-confirm" role="group" aria-label={`Remove the ${kindLabel[edition.kind].toLowerCase()}?`}>
                    <button className="button small danger" disabled={busy} autoFocus onClick={() => void remove(edition)}>
                      Yes, remove it
                    </button>
                    <button className="button small" disabled={busy} onClick={() => setRemoving(null)}>
                      Keep it
                    </button>
                  </span>
                ) : (
                  <button
                    className="button small"
                    disabled={busy}
                    aria-label={work.editions.length > 1 ? `Remove from library: ${kindLabel[edition.kind]}` : undefined}
                    onClick={() => setRemoving(edition.id)}
                  >
                    Remove from library
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Join with another book">
        <h3>The same book as another one?</h3>
        <p className="edit-hint">Joining moves this book's editions into the other, which keeps its own title and details.</p>
        <label>
          <span className="visually-hidden">Find the other book</span>
          <input type="search" placeholder="Find the other book" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <ul className="edit-rows">
          {others.map((other) => (
            <li key={other.id}>
              <span>
                {other.title}
                <small>
                  {[other.authors.join(", "), other.editions.map((edition) => kindLabel[edition.kind]).join(" and ")].filter(Boolean).join(" · ")}
                </small>
              </span>
              <button className="button small" disabled={busy} aria-label={`Join with ${other.title}`} onClick={() => void mergeInto(other)}>
                Join
              </button>
            </li>
          ))}
          {others.length === 0 && query.trim() && <li className="edit-hint">Nothing by that name.</li>}
        </ul>
      </section>
    </div>
  );
}
