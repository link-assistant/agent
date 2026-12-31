// Reads a response body, failing as soon as it exceeds `max` bytes instead of
// buffering an oversized, chunked or endless body before checking its size
// (upstream 69f1ec22e3, #33259).
export async function readBounded(
  response: Response,
  max: number,
  tooLarge: () => Error
): Promise<Buffer> {
  const length = Number.parseInt(
    response.headers.get('content-length') ?? '',
    10
  );
  if (Number.isSafeInteger(length) && length > max) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  // Bound allocation even for millions of tiny chunks or a misleading length.
  let body = Buffer.allocUnsafe(Math.min(max, length > 0 ? length : 65536));
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body.subarray(0, size);
      const end = size + value.byteLength;
      if (end > max) {
        await reader.cancel().catch(() => {});
        throw tooLarge();
      }
      if (end > body.length) {
        const next = Buffer.allocUnsafe(
          Math.min(max, Math.max(end, 2 * body.length))
        );
        body.copy(next, 0, 0, size);
        body = next;
      }
      body.set(value, size);
      size = end;
    }
  } finally {
    reader.releaseLock();
  }
}
