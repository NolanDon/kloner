/**
 * Minimal ZIP writer for the extension capture upload.
 *
 * No dependencies: files are deflated with the platform CompressionStream
 * and packed into a standard ZIP (method 8 = deflate, method 0 = stored).
 * The backend extracts the archive with its normal archive tools, so the
 * output must be a plain, well-formed ZIP.
 */

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  // "deflate-raw" is raw RFC 1951 DEFLATE, which is what ZIP method 8
  // needs. ("deflate" is zlib-wrapped and would corrupt the archive.)
  const stream = new Blob([data as BlobPart])
    .stream()
    .pipeThrough(new CompressionStream("deflate-raw"));
  const buf = await new Response(stream).arrayBuffer();
  return new Uint8Array(buf);
}

function u16le(value: number): Uint8Array {
  const out = new Uint8Array(2);
  new DataView(out.buffer).setUint16(0, value & 0xffff, true);
  return out;
}

function u32le(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, true);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

type ZipEntry = {
  name: string;
  nameBytes: Uint8Array;
  crc: number;
  compressed: Uint8Array;
  uncompressedSize: number;
  method: number;
  localHeaderOffset: number;
};

/**
 * Build a ZIP archive from in-memory files. Files that do not shrink under
 * deflate are stored. Directory entries are not written; paths use `/`.
 */
export async function buildZip(
  files: Array<{ path: string; data: Uint8Array }>,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const entries: ZipEntry[] = [];
  let offset = 0;
  const encoder = new TextEncoder();

  for (const file of files) {
    const nameBytes = encoder.encode(file.path);
    if (nameBytes.length > 0xffff) {
      throw new Error(`zip path too long: ${file.path}`);
    }
    const crc = crc32(file.data);
    let compressed = await deflateRaw(file.data);
    let method = 8;
    if (compressed.length >= file.data.length) {
      compressed = file.data;
      method = 0;
    }
    const localHeader = concat([
      u32le(0x04034b50),
      u16le(20),
      u16le(0x0800), // UTF-8 filenames
      u16le(method),
      u16le(0), // mod time
      u16le(0), // mod date
      u32le(crc),
      u32le(compressed.length),
      u32le(file.data.length),
      u16le(nameBytes.length),
      u16le(0), // extra length
      nameBytes,
    ]);
    entries.push({
      name: file.path,
      nameBytes,
      crc,
      compressed,
      uncompressedSize: file.data.length,
      method,
      localHeaderOffset: offset,
    });
    chunks.push(localHeader, compressed);
    offset += localHeader.length + compressed.length;
  }

  const centralStart = offset;
  for (const entry of entries) {
    const central = concat([
      u32le(0x02014b50),
      u16le(20), // version made by
      u16le(20), // version needed
      u16le(0x0800),
      u16le(entry.method),
      u16le(0),
      u16le(0),
      u32le(entry.crc),
      u32le(entry.compressed.length),
      u32le(entry.uncompressedSize),
      u16le(entry.nameBytes.length),
      u16le(0), // extra
      u16le(0), // comment
      u16le(0), // disk
      u16le(0), // internal attrs
      u32le(0), // external attrs
      u32le(entry.localHeaderOffset),
      entry.nameBytes,
    ]);
    chunks.push(central);
    offset += central.length;
  }

  const centralSize = offset - centralStart;
  const end = concat([
    u32le(0x06054b50),
    u16le(0),
    u16le(0),
    u16le(entries.length),
    u16le(entries.length),
    u32le(centralSize),
    u32le(centralStart),
    u16le(0),
  ]);
  chunks.push(end);

  return concat(chunks);
}
