export async function* lines(stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    let index: number;
    while ((index = pending.indexOf('\n')) !== -1) {
      yield pending.slice(0, index).replace(/\r$/, '');
      pending = pending.slice(index + 1);
    }
  }
  pending += decoder.decode();
  if (pending) yield pending;
}
