import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { unzipFirst } from "../worker.js";

function makeZip({ method, data, uncompressedSize, name = "a.txt", extra = "" }) {
  const nameBuf = Buffer.from(name);
  const extraBuf = Buffer.from(extra);
  const dataBuf = Buffer.from(data);
  const buf = Buffer.alloc(30 + nameBuf.length + extraBuf.length + dataBuf.length);
  const v = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  v.setUint32(0, 0x04034b50, true);
  v.setUint16(4, 20, true);
  v.setUint16(6, 0, true);
  v.setUint16(8, method, true);
  v.setUint16(10, 0, true);
  v.setUint16(12, 0, true);
  v.setUint32(14, 0, true);
  v.setUint32(18, dataBuf.length, true);
  v.setUint32(22, uncompressedSize ?? dataBuf.length, true);
  v.setUint16(26, nameBuf.length, true);
  v.setUint16(28, extraBuf.length, true);
  nameBuf.copy(buf, 30);
  extraBuf.copy(buf, 30 + nameBuf.length);
  dataBuf.copy(buf, 30 + nameBuf.length + extraBuf.length);
  return buf;
}

function toArrayBuffer(u8) {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
}

test("a stored (method 0) entry returns exactly the original bytes", async () => {
  const original = Buffer.from("hello stored world");
  const zip = makeZip({ method: 0, data: original });
  const out = await unzipFirst(toArrayBuffer(zip));
  assert.deepEqual(Buffer.from(out), original);
});

test("a deflate (method 8) entry, compressed with zlib.deflateRawSync, returns exactly the original bytes", async () => {
  const original = Buffer.from("hello deflated world ".repeat(20));
  const compressed = deflateRawSync(original);
  const zip = makeZip({ method: 8, data: compressed, uncompressedSize: original.length });
  const out = await unzipFirst(toArrayBuffer(zip));
  assert.deepEqual(Buffer.from(out), original);
});

test("an unsupported compression method throws /unsupported zip compression method/", async () => {
  const original = Buffer.from("hello");
  const zip = makeZip({ method: 9, data: original });
  await assert.rejects(() => unzipFirst(toArrayBuffer(zip)), /unsupported zip compression method/);
});

test("a buffer truncated inside the entry data throws /truncated zip entry/", async () => {
  const original = Buffer.from("hello truncated world");
  const zip = makeZip({ method: 0, data: original });
  const truncated = zip.subarray(0, zip.length - 5);
  await assert.rejects(() => unzipFirst(toArrayBuffer(truncated)), /truncated zip entry/);
});

test("a buffer that is not a zip throws /not a zip/", async () => {
  const buf = Buffer.from("this is not a zip file at all");
  await assert.rejects(() => unzipFirst(toArrayBuffer(buf)), /not a zip/);
});
