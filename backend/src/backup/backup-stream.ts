/**
 * Small helpers for reading byte streams in exact pieces (used by the backup encryption and the file archive). Pure, node only.
 */

/** A piece of a byte stream as a Buffer, without copying. A string is taken as UTF-8. */
export function toBuffer(piece: Uint8Array | string): Buffer {
  if (typeof piece === 'string') return Buffer.from(piece, 'utf8');
  return Buffer.from(piece.buffer, piece.byteOffset, piece.byteLength);
}

/** Reads an async stream of bytes in pieces of an exact size, whatever size the source pieces have. */
export class ByteReader {
  private parts: Buffer[] = [];
  private held = 0;
  private finished = false;
  private readonly iterator: AsyncIterator<Uint8Array | string>;

  constructor(source: AsyncIterable<Uint8Array | string>) {
    this.iterator = source[Symbol.asyncIterator]();
  }

  /** Up to `n` bytes (a copy); fewer only at the end of the stream; empty when the stream is over. */
  async read(n: number): Promise<Buffer> {
    while (this.held < n && !this.finished) {
      const next = await this.iterator.next();
      if (next.done) {
        this.finished = true;
        break;
      }
      const buffer = toBuffer(next.value);
      if (buffer.length > 0) {
        this.parts.push(buffer);
        this.held += buffer.length;
      }
    }
    if (this.held === 0) return Buffer.alloc(0);
    const all = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts, this.held);
    const take = Math.min(n, all.length);
    const out = Buffer.from(all.subarray(0, take));
    const rest = all.subarray(take);
    this.parts = rest.length > 0 ? [rest] : [];
    this.held = rest.length;
    return out;
  }

  /** Lets the source clean up (closes a file) when the reader stops early. */
  async close(): Promise<void> {
    await this.iterator.return?.();
  }
}
