import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

export interface ZipFile {
  path: string;
  data: Buffer;
}

/** DOS date and time, as a ZIP header carries them (local time, two-second resolution). */
function dosStamp(d: Date): { time: number; date: number } {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** Already-compressed formats are stored as they are; text is deflated. */
const STORED = /\.(jpe?g|png|webp|heic|pdf)$/i;

/**
 * US-063: a plain ZIP archive — no dependency, readable by every operating system's built-in tool.
 * Names are UTF-8 (general-purpose flag bit 11), so "Factura Ñ.pdf" arrives as written.
 */
export function zip(files: ZipFile[], at: Date): Buffer {
  const { time, date } = dosStamp(at);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.path, 'utf8');
    const store = STORED.test(file.path);
    const body = store ? file.data : deflateRawSync(file.data);
    const crc = crc32(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(store ? 0 : 8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(file.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export class ZipFormatError extends Error {
  constructor(readonly code: 'archive_unreadable' | 'archive_too_large') {
    super(code);
  }
}

/**
 * US-066: reads an archive back — the ones `zip` writes, and the same files re-zipped by an operating
 * system's own tool. Only stored and deflated entries; every entry's CRC is checked, and nothing may
 * unpack past `maxBytes` in all, so a small upload cannot swell into an enormous one.
 */
export function unzip(archive: Buffer, maxBytes: number): ZipFile[] {
  const fail = (): never => {
    throw new ZipFormatError('archive_unreadable');
  };
  // The end-of-directory record sits in the last 22 bytes, or before a comment of up to 64 KiB.
  let end = -1;
  for (let i = archive.length - 22; i >= Math.max(0, archive.length - 22 - 0xffff); i--) {
    if (archive.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) fail();
  const count = archive.readUInt16LE(end + 10);
  let at = archive.readUInt32LE(end + 16);
  const files: ZipFile[] = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > archive.length || archive.readUInt32LE(at) !== 0x02014b50) fail();
    const flags = archive.readUInt16LE(at + 8);
    const method = archive.readUInt16LE(at + 10);
    const crc = archive.readUInt32LE(at + 16);
    const packed = archive.readUInt32LE(at + 20);
    const size = archive.readUInt32LE(at + 24);
    const nameLength = archive.readUInt16LE(at + 28);
    const extraLength = archive.readUInt16LE(at + 30);
    const commentLength = archive.readUInt16LE(at + 32);
    const local = archive.readUInt32LE(at + 42);
    const path = archive.subarray(at + 46, at + 46 + nameLength).toString(flags & 0x0800 ? 'utf8' : 'latin1');
    at += 46 + nameLength + extraLength + commentLength;
    if (flags & 0x0001) fail(); // encrypted
    if (path.endsWith('/')) continue; // a folder
    total += size;
    if (total > maxBytes) throw new ZipFormatError('archive_too_large');
    if (local + 30 > archive.length || archive.readUInt32LE(local) !== 0x04034b50) fail();
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    if (start + packed > archive.length) fail();
    const body = archive.subarray(start, start + packed);
    let data: Buffer;
    if (method === 0) data = Buffer.from(body);
    else if (method === 8) {
      try {
        data = inflateRawSync(body, { maxOutputLength: Math.max(size, 1) });
      } catch {
        return fail();
      }
    } else return fail();
    if (data.length !== size || crc32(data) !== crc) fail();
    files.push({ path, data });
  }
  return files;
}
