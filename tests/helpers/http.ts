/**
 * A request body sent in 64 KiB chunks, without a declared length: the server only knows its size
 * by reading it. `pulled.bytes` counts what the server actually read, so a test can tell a server
 * that stops at its cap from one that reads everything and refuses afterwards. Goes with
 * `duplex: "half"` in the request init.
 */
export function chunked(body: string, pulled = { bytes: 0 }) {
  const bytes = new TextEncoder().encode(body);
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (pulled.bytes >= bytes.byteLength) return controller.close();
      const part = bytes.subarray(pulled.bytes, pulled.bytes + 65_536);
      pulled.bytes += part.byteLength;
      controller.enqueue(part);
    },
  });
}
