import { useState, type FormEvent } from "react";
import type { Collection, Work } from "../api/types";
import { uuid } from "../reader/annotations";
import { getSync, useCollections } from "../sync";
import { CheckIcon, PlusIcon, TrashIcon } from "../ui/icons";

// Collections: shelves the user makes. They sync through the server, so the
// same shelves appear in every app (docs/api.md, "Collection").

function create(name: string, workIds: string[] = []): string {
  const id = uuid();
  getSync().saveCollection({ id, name, work_ids: workIds, created_at: Date.now(), deleted: false });
  return id;
}

/** A small form that names a new shelf. */
function NewShelf({ onCreate, onCancel }: { onCreate: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed) onCreate(trimmed);
    else onCancel();
  };
  return (
    <form className="shelf-form" onSubmit={submit}>
      <input
        autoFocus
        value={name}
        maxLength={80}
        placeholder="Name the collection"
        aria-label="Name of the new collection"
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
        onBlur={() => !name.trim() && onCancel()}
      />
      <button className="button small primary" type="submit">
        Add
      </button>
    </form>
  );
}

interface BarProps {
  /** The shelf being shown, or null for the whole library. */
  selected: Collection | null;
  onSelect: (id: string | null) => void;
}

/** The row of shelves above the library grid. */
export function ShelfBar({ selected, onSelect }: BarProps) {
  const collections = useCollections();
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState("");

  return (
    <div className="shelves">
      <div className="shelf-row" role="group" aria-label="Collections">
        {collections.length > 0 && (
          <button className="chip" aria-pressed={selected === null} onClick={() => onSelect(null)}>
            Everything
          </button>
        )}
        {collections.map((collection) => (
          <button
            key={collection.id}
            className="chip"
            aria-pressed={selected?.id === collection.id}
            onClick={() => {
              setRenaming(false);
              onSelect(selected?.id === collection.id ? null : collection.id);
            }}
          >
            {collection.name}
            <small>{collection.work_ids.length}</small>
          </button>
        ))}
        {adding ? (
          <NewShelf
            onCancel={() => setAdding(false)}
            onCreate={(text) => {
              onSelect(create(text));
              setAdding(false);
            }}
          />
        ) : (
          <button className="chip add" aria-label="New collection" title="New collection" onClick={() => setAdding(true)}>
            <PlusIcon />
            {collections.length === 0 && "New collection"}
          </button>
        )}
      </div>
      {selected && (
        <div className="shelf-tools">
          {renaming ? (
            <form
              className="shelf-form"
              onSubmit={(event) => {
                event.preventDefault();
                const trimmed = name.trim();
                if (trimmed && trimmed !== selected.name) getSync().saveCollection({ ...selected, name: trimmed });
                setRenaming(false);
              }}
            >
              <input
                autoFocus
                value={name}
                maxLength={80}
                aria-label="Collection name"
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => event.key === "Escape" && setRenaming(false)}
              />
              <button className="button small primary" type="submit">
                Save
              </button>
            </form>
          ) : (
            <>
              <button
                className="button small"
                onClick={() => {
                  setName(selected.name);
                  setRenaming(true);
                }}
              >
                Rename
              </button>
              <button
                className="button small danger"
                onClick={() => {
                  getSync().saveCollection({ ...selected, deleted: true });
                  onSelect(null);
                }}
              >
                <TrashIcon />
                Delete collection
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** On a work's page: which shelves it is on, to add or remove it. */
export function WorkShelves({ work }: { work: Work }) {
  const collections = useCollections();
  const [adding, setAdding] = useState(false);
  const toggle = (collection: Collection) => {
    const on = collection.work_ids.includes(work.id);
    getSync().saveCollection({
      ...collection,
      work_ids: on ? collection.work_ids.filter((id) => id !== work.id) : [...collection.work_ids, work.id],
    });
  };
  return (
    <div className="work-shelves">
      <h3>Collections</h3>
      <div className="shelf-row" role="group" aria-label="Collections this title is in">
        {collections.map((collection) => {
          const on = collection.work_ids.includes(work.id);
          return (
            <button key={collection.id} className="chip" aria-pressed={on} onClick={() => toggle(collection)}>
              {on && <CheckIcon />}
              {collection.name}
            </button>
          );
        })}
        {adding ? (
          <NewShelf
            onCancel={() => setAdding(false)}
            onCreate={(name) => {
              create(name, [work.id]);
              setAdding(false);
            }}
          />
        ) : (
          <button className="chip add" onClick={() => setAdding(true)}>
            <PlusIcon />
            New collection
          </button>
        )}
      </div>
    </div>
  );
}
