import { errorCode } from "../lib/errors";
import { saveBlob } from "../lib/product-components";

/**
 * Downloads the parts of one file in order, a few at a time, and saves them as a single file that
 * only appears once every part was checked (#1024). Two destinations:
 *
 * - a large file, where the browser has `showSaveFilePicker` (Chromium): each part goes to disk as
 *   it arrives. The browser writes to a temporary file and only `close` puts it in place, so a
 *   failure or a cancellation never leaves part of the file under the chosen name;
 * - the others: in memory until the end, then saved at once. The person sees no extra dialog, and
 *   the memory stops at `STREAM_FROM_BYTES` except where the browser cannot stream.
 */

/** Parts downloading or waiting their turn at once: what bounds the memory of a streamed file. */
export const PARTS_AT_ONCE = 4;
/** From this size the person chooses where to save, so the file goes straight to disk. */
export const STREAM_FROM_BYTES = 32 * 1024 * 1024;

type SaveHandle = {
  createWritable(): Promise<{
    write(bytes: ArrayBuffer): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;
  getFile(): Promise<{ size: number }>;
  /** Chromium only, like the picker, but newer than it. */
  remove?(): Promise<void>;
};
type SavePicker = (options: { suggestedName: string }) => Promise<SaveHandle>;

type Destination = {
  /** Where the file ends up: the picker's place, or the browser's downloads. */
  place: "disk" | "downloads";
  write(bytes: ArrayBuffer): Promise<void> | void;
  /** Puts the whole file in place. */
  finish(): Promise<void> | void;
  /** Lets go of everything written so far. */
  discard(): Promise<void> | void;
};

function inMemory(type: string, name: string): Destination {
  // A Blob per part: the bytes leave the page's heap as each one is checked.
  let chunks: Blob[] = [];
  return {
    place: "downloads",
    write: (bytes) => void chunks.push(new Blob([bytes])),
    finish: () => saveBlob(new Blob(chunks, { type }), name),
    discard: () => void (chunks = []),
  };
}

/**
 * The picker creates an empty file for a new name. A file that was already there keeps its
 * content until `close`, and stays.
 */
async function removeEmpty(handle: SaveHandle) {
  if ((await handle.getFile()).size === 0) await handle.remove?.();
}
async function onDisk(handle: SaveHandle): Promise<Destination> {
  const file = await handle.createWritable().catch(async (failure: unknown) => {
    await removeEmpty(handle).catch(() => undefined);
    throw failure;
  });
  return {
    place: "disk",
    write: (bytes) => file.write(bytes),
    finish: () => file.close(),
    discard: async () => {
      await file.abort();
      await removeEmpty(handle);
    },
  };
}

/** Call it from the click, before any wait: the picker only opens on a gesture. */
async function chooseDestination(size: number, type: string, name: string): Promise<Destination> {
  const picker = (globalThis as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (!picker || size < STREAM_FROM_BYTES) return inMemory(type, name);
  let handle: SaveHandle;
  try {
    handle = await picker.call(globalThis, { suggestedName: name });
  } catch (failure) {
    // Closing the picker gives up the download; a browser that refuses to open it does not.
    if (failure instanceof DOMException && failure.name === "AbortError") throw failure;
    return inMemory(type, name);
  }
  return onDisk(handle);
}

/** Between two requests of a ticket the server refused for now. */
export const TICKET_PAUSE_MS = 10_000;
/** Two windows of the limit (one minute each): past it, something else is spending the tickets. */
export const TICKET_ATTEMPTS = 13;

/** Waits `ms`, or rejects as soon as the download is aborted. */
function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * A ticket for a part, waiting while the server only refuses for the tickets per minute (#1108): a
 * report of more parts than that would otherwise fail halfway and start over from the first one.
 * Any other refusal ends the download at once. `onWait` runs with `true` when a wait starts and
 * with `false` when the ticket comes.
 */
export async function ticketInTurn<Grant>(
  ask: () => Promise<Grant>,
  signal: AbortSignal,
  onWait: (waiting: boolean) => void,
) {
  for (let attempt = 1; ; attempt++) {
    try {
      const grant = await ask();
      if (attempt > 1) onWait(false);
      return grant;
    } catch (failure) {
      if (errorCode(failure) !== "RATE_LIMITED" || attempt === TICKET_ATTEMPTS) throw failure;
    }
    signal.throwIfAborted();
    onWait(true);
    await pause(TICKET_PAUSE_MS, signal);
  }
}

/**
 * `load` answers a part already checked. Aborting `controller` stops every transfer and rejects
 * at once, even with a request that never answers; a failure aborts it too.
 */
export async function downloadParts<Part extends { size: number }>({
  parts,
  load,
  controller,
  type,
  name,
}: {
  parts: readonly Part[];
  load: (part: Part, signal: AbortSignal) => Promise<ArrayBuffer>;
  controller: AbortController;
  type: string;
  name: string;
}) {
  const { signal } = controller;
  const size = parts.reduce((sum, part) => sum + part.size, 0);
  const destination = await chooseDestination(size, type, name);
  try {
    signal.throwIfAborted();
    const aborted = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true }),
    );
    aborted.catch(() => undefined);
    const waiting: Array<Promise<ArrayBuffer>> = [];
    let next = 0;
    while (next < parts.length || waiting.length) {
      while (next < parts.length && waiting.length < PARTS_AT_ONCE) {
        const transfer = load(parts[next++]!, signal);
        // Whoever is not awaited when another part fails is aborted below, not left unhandled.
        transfer.catch(() => undefined);
        waiting.push(transfer);
      }
      // Still counted while it is written, so the next one only starts afterwards.
      await destination.write(await Promise.race([waiting[0]!, aborted]));
      signal.throwIfAborted();
      void waiting.shift();
    }
    await destination.finish();
    return destination.place;
  } catch (failure) {
    controller.abort(failure);
    await Promise.resolve(destination.discard()).catch(() => undefined);
    throw failure;
  }
}
