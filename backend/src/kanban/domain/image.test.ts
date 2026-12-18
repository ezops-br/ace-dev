import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { checkImage, MAX_IMAGE_BYTES } from "./image.js";

test("optional, bounded PNG with intact chunks, dimensions and end", async () => {
  const png = await readFile(new URL("../../../test/fixtures/checkpoint/a.png", import.meta.url));
  assert.equal(await checkImage(undefined), false);
  assert.equal(await checkImage(png.toString("base64")), true);
  const wide = Buffer.from(png);
  wide.writeUInt32BE(4097, 16);
  wide.writeUInt32BE(crc32(wide.subarray(12, 29)), 29);
  const corrupt = Buffer.from(png);
  corrupt[corrupt.length - 5] ^= 1;
  for (const file of [Buffer.alloc(0), Buffer.alloc(MAX_IMAGE_BYTES + 1), Buffer.from("<svg/>"), png.subarray(0, 30),
    wide, corrupt, Buffer.concat([png, Buffer.from("tail")])]) {
    await assert.rejects(checkImage(file.toString("base64")), /Choose a PNG/);
  }
});

function chunk(type: string, data: Buffer) {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

function png(width: number, height: number, encoding: number[], rows: Buffer, palette?: Buffer) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header.set(encoding, 8);
  const compressed = deflateSync(rows);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    ...(palette ? [chunk("PLTE", palette)] : []), chunk("IDAT", compressed.subarray(0, 3)),
    chunk("IDAT", compressed.subarray(3)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

test("PNG variants include packed indexed, filtered RGB and 16-bit Adam7 RGBA", async () => {
  assert.ok(await checkImage(png(9, 1, [2, 3, 0, 0, 0], Buffer.from([0, 27, 27, 0]), Buffer.alloc(4 * 3))));
  assert.ok(await checkImage(png(1, 1, [8, 2, 0, 0, 0], Buffer.from([4, 12, 34, 56]))));
  // All seven passes of an 8x8 image have a total of 15 rows and 64 pixels.
  assert.ok(await checkImage(png(8, 8, [16, 6, 0, 0, 1], Buffer.alloc(15 + 64 * 8))));
});

test("PNG rejects invalid header encoding, palette, sparse or excessive pixels and unknown filter", async () => {
  const gray = [8, 0, 0, 0, 0];
  for (const encoding of [[4, 2, 0, 0, 0], [8, 1, 0, 0, 0], [8, 0, 1, 0, 0], [8, 0, 0, 1, 0], [8, 0, 0, 0, 2]]) {
    await assert.rejects(checkImage(png(1, 1, encoding, Buffer.alloc(2))), /Choose a PNG/);
  }
  await assert.rejects(checkImage(png(1, 1, [8, 3, 0, 0, 0], Buffer.alloc(2))), /Choose a PNG/);
  for (const rows of [Buffer.alloc(0), Buffer.alloc(1), Buffer.alloc(100000), Buffer.from([5, 0])]) {
    await assert.rejects(checkImage(png(1, 1, gray, rows)), /Choose a PNG/);
  }
});
