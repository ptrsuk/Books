import type { Picked } from "./importing";

// Kept apart from the import sheet, which loads on first use: a drop has to
// be read at once, before the browser lets go of it.

/** Every file in what was dropped, folders walked through. */
export async function droppedFiles(transfer: DataTransfer): Promise<Picked<File>[]> {
  type Entry = { isFile: boolean; isDirectory: boolean; fullPath: string; file(ok: (file: File) => void, no: (error: unknown) => void): void; createReader(): { readEntries(ok: (entries: Entry[]) => void, no: (error: unknown) => void): void } };
  const entries: Entry[] = [];
  // The plain list of files is taken at once as well: it is what there is when a browser
  // gives no entries, or gives entries it then will not read.
  const loose = new Map<string, File>();
  for (const file of transfer.files) loose.set(file.name, file);
  for (const item of transfer.items) {
    if (item.kind !== "file") continue;
    const file = item.getAsFile();
    if (file && !loose.has(file.name)) loose.set(file.name, file);
    const entry = (item as unknown as { webkitGetAsEntry?: () => unknown }).webkitGetAsEntry?.();
    if (entry) entries.push(entry as Entry);
  }
  const plain = (): Picked<File>[] => [...loose.values()].map((file) => ({ file, name: file.name }));
  if (entries.length === 0) return plain();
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
  try {
    for (const entry of entries) await walk(entry);
  } catch {
    return plain();
  }
  return found.length > 0 ? found : plain();
}
