export async function boundedBody(res: Response, limit: number): Promise<Buffer> {
  if (!res.ok || !res.body || Number(res.headers.get("content-length")) > limit) {
    await res.body?.cancel();
    throw new Error("response unavailable or too large");
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, bytes);
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      throw new Error("response exceeded size limit");
    }
    chunks.push(Buffer.from(value));
  }
}
