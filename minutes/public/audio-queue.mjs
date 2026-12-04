export function createAudioQueue(send, onChange = () => {}) {
  const chunks = [];
  let next = 0;
  let sending;

  async function drain() {
    while (next < chunks.length) {
      try {
        await send(next, chunks[next]);
      } catch {
        onChange(chunks.length - next);
        return false;
      }
      next += 1;
      onChange(0);
    }
    return true;
  }

  return {
    add(chunk) { chunks.push(chunk); },
    flush() {
      sending ??= drain().finally(() => { sending = undefined; });
      return sending;
    },
    get count() { return chunks.length; },
    get pending() { return chunks.length - next; },
    recording(type) { return new Blob(chunks, { type }); },
  };
}
