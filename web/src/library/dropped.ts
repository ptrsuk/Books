import type { Picked } from "./import";

// Kept apart from the import sheet, which loads on first use: a drop has to
// be read at once, before the browser lets go of it.

/** Every file in what was dropped, folders walked through. */
export async function droppedFiles(transfer: DataTransfer): Promise<Picked<File>[]> {
  type Entry = { isFile: boolean; isDirectory: boolean; fullPath: string; file(ok: (file: File) => void, no: (error: unknown) => void): void; createReader(): { readEntries(ok: (entries: Entry[]) => void, no: (error: unknown) => void): void } };
  const entries: Entry[] = [];
  for (const item of transfer.items) {
    const entry = (item as unknown as { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.();
    if (entry) entries.push(entry as Entry);
  }
  if (entries.length === 0) return [...transfer.files].map((file) => ({ file, name: file.name }));
  const found: Picked<File>[] = [];
  const walk = async (entry: Entry): Promise<void> => {
    if (entry.isFile) {
      const file = await new Promise<File>((ok, no) => entry.file(ok, no));
      found.push({ file, name: file.name, relativePath: entry.fullPath.replace(/^\//, "") });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        // A folder is read in batches until an empty one comes back.
        const batch = await new Promise<Entry[]>((ok, no) => reader.readEntries(ok, no));
        if (batch.length === 0) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const entry of entries) await walk(entry);
  return found;
}
