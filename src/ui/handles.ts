/**
 * Where a loaded file came from on disk, so a save dialog can open in the
 * same folder.
 *
 * Only Chromium browsers (Chrome, Edge, Arc) expose file handles. Elsewhere
 * every function here quietly does nothing and saving falls back to a plain
 * download into the browser's downloads folder.
 */

interface SaveType {
  description: string;
  accept: Record<string, string[]>;
}

interface PickerWindow {
  showOpenFilePicker?: (opts: {
    multiple?: boolean;
    types?: SaveType[];
    excludeAcceptAllOption?: boolean;
  }) => Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?: (opts: {
    suggestedName?: string;
    startIn?: FileSystemHandle;
    types?: SaveType[];
  }) => Promise<FileSystemFileHandle>;
}

type HandleItem = DataTransferItem & {
  getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
};

const picker = window as unknown as PickerWindow;
const handles = new WeakMap<File, FileSystemFileHandle>();

export const canPickFiles = (): boolean => typeof picker.showOpenFilePicker === 'function';

/** The handle a file was loaded from, if the browser gave one. */
export const handleOf = (file: File): FileSystemFileHandle | null => handles.get(file) ?? null;

/**
 * Files from a drop, each paired with its handle where available. The handle
 * requests have to start inside the drop event, before anything is awaited,
 * or the browser has already emptied the DataTransfer.
 */
export async function filesFromDrop(dt: DataTransfer | null): Promise<File[]> {
  if (!dt) return [];
  const items = [...dt.items].filter((i) => i.kind === 'file') as HandleItem[];
  const pending = items.map((i) => ({
    file: i.getAsFile(),
    handle: i.getAsFileSystemHandle?.().catch(() => null) ?? Promise.resolve(null),
  }));
  const files: File[] = [];
  for (const { file, handle } of pending) {
    if (!file) continue;
    const h = await handle;
    if (h?.kind === 'file') handles.set(file, h as FileSystemFileHandle);
    files.push(file);
  }
  return files.length ? files : [...dt.files];
}

/** Browse for files through the picker that returns handles. Empty when cancelled. */
export async function pickFiles(): Promise<File[]> {
  try {
    const picked = await picker.showOpenFilePicker!({
      multiple: true,
      types: [
        { description: 'LUTs', accept: { 'application/octet-stream': ['.cube'] } },
        { description: 'Images', accept: { 'image/*': ['.png', '.jpg', '.jpeg', '.webp', '.avif'] } },
      ],
    });
    return Promise.all(
      picked.map(async (h) => {
        const file = await h.getFile();
        handles.set(file, h);
        return file;
      }),
    );
  } catch {
    return []; // Cancelled.
  }
}

/**
 * Save through a dialog that opens in `near`'s folder. Returns false when the
 * browser has no save dialog, so the caller can fall back to a download; null
 * when the person cancelled; the saved name otherwise.
 */
export async function saveNear(
  near: FileSystemFileHandle | null,
  name: string,
  data: BlobPart,
  type = 'text/plain',
): Promise<string | null | false> {
  if (!near || typeof picker.showSaveFilePicker !== 'function') return false;
  const ext = name.slice(name.lastIndexOf('.'));
  let target: FileSystemFileHandle;
  try {
    target = await picker.showSaveFilePicker({
      suggestedName: name,
      startIn: near,
      types: [{ description: `${ext} file`, accept: { [type]: [ext] } }],
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    return false;
  }
  const out = await target.createWritable();
  await out.write(new Blob([data], { type }));
  await out.close();
  return target.name;
}
