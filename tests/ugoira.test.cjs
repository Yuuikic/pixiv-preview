"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../src/ugoira.js"), "utf8");

function buildStoreZip(entries, {
  corruptEocd = false,
  flags = 0,
  method = 0,
  compressedSizeOverride = null,
  uncompressedSizeOverride = null,
  eocdCountOverride = null
} = {}) {
  const encoder = new TextEncoder();
  const localChunks = [];
  const cdChunks = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = entry.data instanceof Uint8Array ? entry.data : encoder.encode(entry.data);
    const entryMethod = entry.method ?? method;
    const entryFlags = entry.flags ?? flags;
    const compressedSize = compressedSizeOverride ?? dataBytes.length;
    const uncompressedSize = uncompressedSizeOverride ?? dataBytes.length;

    const localHeader = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(localHeader);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, entryFlags, true);
    lv.setUint16(8, entryMethod, true);
    lv.setUint32(18, compressedSize, true);
    lv.setUint32(22, uncompressedSize, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(localHeader, 30).set(nameBytes);

    localChunks.push(new Uint8Array(localHeader), dataBytes);

    const cdHeader = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(cdHeader);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, entryFlags, true);
    cv.setUint16(10, entryMethod, true);
    cv.setUint32(20, compressedSize, true);
    cv.setUint32(24, uncompressedSize, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint32(42, localOffset, true);
    new Uint8Array(cdHeader, 46).set(nameBytes);
    cdChunks.push(new Uint8Array(cdHeader));

    localOffset += 30 + nameBytes.length + dataBytes.length;
  }

  const cdSize = cdChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, corruptEocd ? 0x00000000 : 0x06054b50, true);
  ev.setUint16(8, eocdCountOverride ?? entries.length, true);
  ev.setUint16(10, eocdCountOverride ?? entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, localOffset, true);
  ev.setUint16(20, 0, true);

  const totalSize = localOffset + cdSize + 22;
  const result = new Uint8Array(totalSize);
  let cursor = 0;
  for (const chunk of [...localChunks, ...cdChunks, new Uint8Array(eocd)]) {
    result.set(chunk, cursor);
    cursor += chunk.length;
  }
  return result.buffer;
}

function loadUgoira(extraGlobals = {}) {
  const listeners = {};
  let now = 0;
  let rafSeq = 0;
  const rafQueue = new Map();
  const context = vm.createContext({
    AbortController,
    Blob,
    DOMException,
    DataView,
    DecompressionStream: undefined,
    TextDecoder,
    Uint8Array,
    URL,
    clearTimeout,
    setTimeout,
    document: {
      hidden: false,
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      removeEventListener(type, fn) {
        listeners[type] = (listeners[type] || []).filter((item) => item !== fn);
      }
    },
    requestAnimationFrame(fn) {
      const id = ++rafSeq;
      rafQueue.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      rafQueue.delete(id);
    },
    performance: { now: () => now },
    ...extraGlobals
  });
  context.globalThis = context;
  vm.runInContext(source, context, { filename: "ugoira.js" });
  return {
    P2Ugoira: context.P2Ugoira,
    listeners,
    stepFrame(ms) {
      now += ms;
      const pending = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, fn] of pending) fn(now);
    },
    pendingRafCount: () => rafQueue.size
  };
}

test("parseZip extracts stored frame files accurately", async () => {
  const { P2Ugoira } = loadUgoira();
  const zip = buildStoreZip([
    { name: "000000.jpg", data: new Uint8Array([1, 2, 3, 4]) },
    { name: "000001.jpg", data: new Uint8Array([5, 6, 7]) }
  ]);
  const files = await P2Ugoira.parseZip(zip);
  assert.equal(files.size, 2);
  assert.deepEqual([...files.get("000000.jpg")], [1, 2, 3, 4]);
  assert.deepEqual([...files.get("000001.jpg")], [5, 6, 7]);
});

test("parseZip rejects invalid, encrypted, oversized, traversal, and unsupported archives", async () => {
  const { P2Ugoira } = loadUgoira();
  await assert.rejects(P2Ugoira.parseZip(new ArrayBuffer(8)), /Invalid/);
  await assert.rejects(P2Ugoira.parseZip(buildStoreZip([{ name: "0.jpg", data: "a" }], { corruptEocd: true })), /directory/);
  await assert.rejects(P2Ugoira.parseZip(buildStoreZip([{ name: "0.jpg", data: "a" }], { flags: 1 })), /Encrypted/);
  await assert.rejects(P2Ugoira.parseZip(buildStoreZip([{ name: "../0.jpg", data: "a" }])), /Unsafe/);
  await assert.rejects(P2Ugoira.parseZip(buildStoreZip([{ name: "/0.jpg", data: "a" }])), /Unsafe/);
  await assert.rejects(P2Ugoira.parseZip(buildStoreZip([{ name: "0.jpg", data: "a" }], { eocdCountOverride: 1001 })), /malformed/);
  await assert.rejects(P2Ugoira.parseZip(buildStoreZip([{ name: "0.jpg", data: "a" }], { method: 8 })), /compression/);
  await assert.rejects(P2Ugoira.parseZip(buildStoreZip([{ name: "0.jpg", data: "a" }], { uncompressedSizeOverride: 70 * 1024 * 1024 })), /limit/);
});

test("loadUgoiraZip decodes frames in order, clamps delays, and disposes bitmaps on abort or error", async () => {
  const { P2Ugoira } = loadUgoira();
  const zip = buildStoreZip([
    { name: "000001.jpg", data: new Uint8Array([2]) },
    { name: "000000.jpg", data: new Uint8Array([1]) }
  ]);
  const closed = [];
  const controller = new AbortController();
  let decodeCalls = 0;

  await assert.rejects(P2Ugoira.loadUgoiraZip({
    zipUrl: "https://i.pximg.net/img-zip-ugoira/img/42_ugoira600x600.zip",
    frames: [
      { file: "000000.jpg", delay: 5 },
      { file: "000001.jpg", delay: 90 }
    ],
    mimeType: "image/jpeg",
    signal: controller.signal,
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => String(zip.byteLength) },
      arrayBuffer: async () => zip
    }),
    decodeFrame: async (bytes) => {
      decodeCalls += 1;
      const bitmap = { width: 600, height: 400, byte: bytes[0], close() { closed.push(bytes[0]); } };
      if (decodeCalls === 2) controller.abort();
      return bitmap;
    }
  }), { name: "AbortError" });
  assert.deepEqual([...closed].sort(), [1, 2]);

  const anim = await P2Ugoira.loadUgoiraZip({
    zipUrl: "https://i.pximg.net/img-zip-ugoira/img/42_ugoira600x600.zip",
    frames: [
      { file: "000000.jpg", delay: 5 },
      { file: "000001.jpg", delay: 20000 }
    ],
    mimeType: "image/jpeg",
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => String(zip.byteLength) },
      arrayBuffer: async () => zip
    }),
    decodeFrame: async (bytes) => ({
      width: 600,
      height: 400,
      byte: bytes[0],
      close() { closed.push(`ok:${bytes[0]}`); }
    })
  });
  assert.equal(anim.width, 600);
  assert.equal(anim.height, 400);
  assert.equal(anim.frames[0].delay, 16);
  assert.equal(anim.frames[1].delay, 10000);
  assert.equal(anim.frames[0].bitmap.byte, 1);
  assert.equal(anim.frames[1].bitmap.byte, 2);
  anim.dispose();
  anim.dispose();
  assert.deepEqual(closed.slice(-2), ["ok:1", "ok:2"]);
});

test("createPlayer advances frames on delay, supports pause/resume, swaps upgrades, and disposes", () => {
  const u = loadUgoira();
  const drawn = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      clearRect() {},
      drawImage(bitmap) { drawn.push(bitmap.id); }
    })
  };
  let disposedFirst = false;
  let disposedSecond = false;
  const states = [];
  const anim1 = {
    width: 600,
    height: 400,
    frames: [
      { bitmap: { id: "a0" }, delay: 50 },
      { bitmap: { id: "a1" }, delay: 100 }
    ],
    dispose() { disposedFirst = true; }
  };
  const anim2 = {
    width: 1200,
    height: 800,
    frames: [
      { bitmap: { id: "b0" }, delay: 50 },
      { bitmap: { id: "b1" }, delay: 100 }
    ],
    dispose() { disposedSecond = true; }
  };

  const player = u.P2Ugoira.createPlayer({
    canvas,
    animation: anim1,
    onStateChange: (paused) => states.push(paused)
  });
  assert.deepEqual(drawn, ["a0"]);
  player.start();
  u.stepFrame(0);
  u.stepFrame(60);
  assert.equal(drawn.at(-1), "a1");

  player.toggle();
  assert.equal(player.isPaused(), true);
  assert.equal(u.pendingRafCount(), 0);
  assert.deepEqual(states, [false, true]);

  player.setAnimation(anim2);
  assert.equal(disposedFirst, true);
  assert.equal(canvas.width, 1200);
  assert.equal(canvas.height, 800);
  assert.equal(drawn.at(-1), "b1");
  assert.equal(player.isPaused(), true);

  player.toggle();
  assert.equal(player.isPaused(), false);
  u.stepFrame(0);
  u.stepFrame(110);
  assert.equal(drawn.at(-1), "b0");

  player.dispose();
  assert.equal(disposedSecond, true);
  assert.equal(u.pendingRafCount(), 0);
});

test("loadUgoiraZip streams chunks with onProgress and enforces MAX_ZIP_BYTES on streams", async () => {
  const { P2Ugoira } = loadUgoira();
  const zip = buildStoreZip([
    { name: "000000.jpg", data: new Uint8Array([10, 20, 30, 40]) },
    { name: "000001.jpg", data: new Uint8Array([50, 60]) }
  ]);
  const bytes = new Uint8Array(zip);
  const split = Math.floor(bytes.length / 2);
  const chunks = [bytes.slice(0, split), bytes.slice(split)];
  const progressEvents = [];

  const anim = await P2Ugoira.loadUgoiraZip({
    zipUrl: "https://i.pximg.net/img-zip-ugoira/img/42_ugoira600x600.zip",
    frames: [
      { file: "000000.jpg", delay: 60 },
      { file: "000001.jpg", delay: 60 }
    ],
    mimeType: "image/jpeg",
    onProgress: (info) => progressEvents.push(info),
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => String(bytes.length) },
      body: {
        getReader() {
          let index = 0;
          return {
            async read() {
              if (index >= chunks.length) return { done: true, value: undefined };
              const value = chunks[index];
              index += 1;
              return { done: false, value };
            },
            releaseLock() {}
          };
        }
      }
    }),
    decodeFrame: async (frameBytes) => ({ width: 100, height: 100, len: frameBytes.length, close() {} })
  });

  assert.deepEqual(JSON.parse(JSON.stringify(progressEvents)), [
    { loaded: split, total: bytes.length },
    { loaded: bytes.length, total: bytes.length }
  ]);
  assert.equal(anim.frames[0].bitmap.len, 4);
  assert.equal(anim.frames[1].bitmap.len, 2);
  anim.dispose();

  await assert.rejects(P2Ugoira.loadUgoiraZip({
    zipUrl: "https://i.pximg.net/img-zip-ugoira/img/42_ugoira600x600.zip",
    frames: [{ file: "000000.jpg", delay: 60 }],
    onProgress: () => {},
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => null },
      body: {
        getReader() {
          let emitted = false;
          return {
            async read() {
              if (emitted) return { done: true, value: undefined };
              emitted = true;
              return { done: false, value: new Uint8Array(P2Ugoira.MAX_ZIP_BYTES + 1) };
            },
            releaseLock() {}
          };
        }
      }
    })
  }), /maximum size/);
});
