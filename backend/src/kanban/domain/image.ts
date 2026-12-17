import { crc32, createInflate } from "node:zlib";
import { Invalid } from "./errors.js";

export const MAX_IMAGE_BYTES = 1024 * 1024;
const invalid = () => new Invalid("Choose a PNG image up to 1 MiB and 4096 pixels per side.");

// Each Adam7 pass starts at (x, y) and samples every (dx, dy) pixels.
const adam7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]];

function* scanlines(width: number, height: number, bitsPerPixel: number, interlaced: number) {
  for (const [x, y, dx, dy] of interlaced ? adam7 : [[0, 0, 1, 1]]) {
    if (x >= width) continue;
    const pixels = Math.ceil((width - x) / dx);
    const bytes = Math.ceil(pixels * bitsPerPixel / 8);
    for (let row = y; row < height; row += dy) yield bytes;
  }
}

// Every row is one filter byte followed by its packed samples. Consume one inflate
// chunk at a time and stop at the declared raster size, including for 16-bit RGBA.
async function checkPixels(compressed: Buffer, rows: Generator<number>) {
  const stream = createInflate();
  stream.end(compressed);
  let remaining = 0;
  try {
    for await (const chunk of stream) {
      for (let offset = 0; offset < chunk.length;) {
        if (!remaining) {
          const row = rows.next();
          if (row.done || chunk[offset++] > 4) throw invalid();
          remaining = row.value;
        }
        const count = Math.min(remaining, chunk.length - offset);
        remaining -= count;
        offset += count;
      }
    }
    if (remaining || !rows.next().done) throw invalid();
  } catch {
    throw invalid();
  } finally {
    stream.destroy();
  }
}

/** Accept a single bounded PNG. Neither its filename nor its browser MIME type is trusted. */
export async function checkImage(image: string | undefined): Promise<boolean> {
  if (image === undefined) return false;
  if (!image.length || image.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) throw invalid();
  const bytes = Buffer.from(image, "base64");
  if (bytes.length < 33 || bytes.length > MAX_IMAGE_BYTES || bytes.toString("base64") !== image ||
      bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
      bytes.toString("latin1", 12, 16) !== "IHDR" || bytes.readUInt32BE(8) !== 13 ||
      crc32(bytes.subarray(12, 29)) !== bytes.readUInt32BE(29)) throw invalid();
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  const depth = bytes[24], color = bytes[25], interlace = bytes[28];
  const channels = [1, 0, 3, 1, 2, 0, 4][color];
  if (!width || !height || width > 4096 || height > 4096 || !channels ||
      ![1, 2, 4, 8, 16].includes(depth) || (depth < 8 && color !== 0 && color !== 3) ||
      (depth === 16 && color === 3) || bytes[26] !== 0 || bytes[27] !== 0 || interlace > 1) throw invalid();

  const data: Buffer[] = [];
  let started = false, ended = false, palette = false;
  for (let offset = 33; offset + 12 <= bytes.length;) {
    const size = bytes.readUInt32BE(offset);
    const end = offset + 8 + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) throw invalid();
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (type === "IDAT") {
      if (ended || (color === 3 && !palette)) throw invalid();
      started = true;
      if (size) data.push(bytes.subarray(offset + 8, end));
    } else if (type === "IEND") {
      if (!data.length || size || end + 4 !== bytes.length) throw invalid();
      await checkPixels(Buffer.concat(data), scanlines(width, height, channels * depth, interlace));
      return true;
    } else if (type === "PLTE") {
      if (started || palette || color === 0 || color === 4 || !size || size % 3 ||
          size > 3 * (color === 3 ? 2 ** depth : 256)) throw invalid();
      palette = true;
    } else {
      if (type === "acTL" || !(bytes[offset + 4] & 32)) throw invalid();
      ended = started;
    }
    offset = end + 4;
  }
  throw invalid();
}
