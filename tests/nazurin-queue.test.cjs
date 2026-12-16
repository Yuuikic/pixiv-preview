"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

function loadQueue({ initialHistory = undefined, submitImpl, onProgressChange, getPacing, gapMs, batchSize, batchPauseMs, limit = 100, captureDelays = false } = {}) {
  const resolvedGapMs = gapMs === undefined && !getPacing ? 0 : gapMs;
  const localData = {};
  if (initialHistory !== undefined) {
    localData.p2NazurinHistory = JSON.parse(JSON.stringify(initialHistory));
  }
  const writes = [];
  const progressEvents = [];
  const recordedDelays = [];
  const customSetTimeout = captureDelays
    ? (fn, ms) => {
      recordedDelays.push(ms);
      queueMicrotask(fn);
      return recordedDelays.length;
    }
    : setTimeout;
  const customClearTimeout = captureDelays ? () => {} : clearTimeout;
  const context = vm.createContext({
    AbortController,
    Date,
    Math,
    Set,
    Map,
    URL,
    clearTimeout: customClearTimeout,
    setTimeout: customSetTimeout
  });
  context.globalThis = context;
  vm.runInContext(read("src/settings.js"), context);
  vm.runInContext(read("src/nazurin-sites.js"), context);
  vm.runInContext(read("src/nazurin-queue.js"), context);

  const storage = {
    async get(key) {
      return key in localData ? { [key]: JSON.parse(JSON.stringify(localData[key])) } : {};
    },
    async set(values) {
      const cloned = JSON.parse(JSON.stringify(values));
      writes.push(cloned);
      Object.assign(localData, cloned);
    }
  };

  const queue = context.P2NazurinQueue.create({
    storage,
    submit: submitImpl || (async () => ({ ok: true, status: "accepted" })),
    onProgressChange: (progress) => {
      progressEvents.push(JSON.parse(JSON.stringify(progress)));
      onProgressChange?.(progress);
    },
    getPacing,
    gapMs: resolvedGapMs,
    batchSize,
    batchPauseMs,
    limit
  });

  return {
    queue,
    P2NazurinQueue: context.P2NazurinQueue,
    localData,
    writes,
    progressEvents,
    recordedDelays,
    async flush() {
      for (let i = 0; i < 80; i += 1) await Promise.resolve();
    }
  };
}

test("workKeyFromUrl namespaces work keys per site and canonicalizes URLs", () => {
  const { P2NazurinQueue } = loadQueue();
  assert.deepEqual(JSON.parse(JSON.stringify(P2NazurinQueue.workKeyFromUrl("https://www.pixiv.net/en/artworks/42?x=1"))), {
    site: "pixiv",
    workKey: "pixiv:42",
    url: "https://www.pixiv.net/artworks/42"
  });
  assert.deepEqual(JSON.parse(JSON.stringify(P2NazurinQueue.workKeyFromUrl("https://konachan.net/post/show/42"))), {
    site: "konachan",
    workKey: "konachan:42",
    url: "https://konachan.com/post/show/42"
  });
  assert.deepEqual(JSON.parse(JSON.stringify(P2NazurinQueue.workKeyFromUrl("https://x.com/artist/status/99/photo/1"))), {
    site: "twitter",
    workKey: "twitter:99",
    url: "https://twitter.com/artist/status/99"
  });
  assert.equal(P2NazurinQueue.workKeyFromUrl("https://www.pixiv.net/"), null);
});

test("fresh initialization with empty storage does not perform extraneous writes", async () => {
  const h = loadQueue();
  await h.queue.ready;
  assert.deepEqual(JSON.parse(JSON.stringify(h.writes)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(await h.queue.list())), []);
});

test("enqueue deduplicates active items, preserves FIFO order, and persists states", async () => {
  let resolveFirst;
  const submitted = [];
  const h = loadQueue({
    submitImpl: ({ artworkUrl }) => {
      submitted.push(artworkUrl);
      if (submitted.length === 1) {
        return new Promise((resolve) => { resolveFirst = resolve; });
      }
      return Promise.resolve({ ok: true, status: "accepted" });
    }
  });

  const first = await h.queue.enqueue([
    "https://www.pixiv.net/artworks/1",
    "https://www.pixiv.net/artworks/2",
    "https://www.pixiv.net/artworks/1?ref=dup"
  ], { sourceOrigin: "https://www.pixiv.net" });
  assert.equal(first.enqueued.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(first.duplicates)), []);

  const dup = await h.queue.enqueue(["https://www.pixiv.net/en/artworks/1"]);
  assert.equal(dup.enqueued.length, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(dup.duplicates)), ["https://www.pixiv.net/artworks/1"]);

  await h.flush();
  assert.deepEqual(submitted, ["https://www.pixiv.net/artworks/1"]);
  resolveFirst({ ok: true, status: "accepted" });
  await h.flush();

  assert.deepEqual(submitted, [
    "https://www.pixiv.net/artworks/1",
    "https://www.pixiv.net/artworks/2"
  ]);
  const list = await h.queue.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].status, "accepted");
  assert.equal(list[1].status, "accepted");
  assert.equal(h.localData.p2NazurinHistory.length, 2);
});

test("recovers interrupted sending items on startup and resumes queued items", async () => {
  const submitted = [];
  const h = loadQueue({
    initialHistory: [
      {
        id: "naz-queued",
        url: "https://www.pixiv.net/artworks/200",
        status: "queued",
        createdAt: 20,
        updatedAt: 20
      },
      {
        id: "naz-sending",
        url: "https://www.pixiv.net/artworks/100",
        status: "sending",
        createdAt: 10,
        updatedAt: 10
      }
    ],
    submitImpl: async ({ artworkUrl }) => {
      submitted.push(artworkUrl);
      return { ok: true, status: "accepted" };
    }
  });

  await h.queue.ready;
  await h.flush();
  assert.deepEqual(submitted, ["https://www.pixiv.net/artworks/200"]);

  const items = await h.queue.list();
  const sendingItem = items.find((item) => item.id === "naz-sending");
  const queuedItem = items.find((item) => item.id === "naz-queued");
  assert.equal(sendingItem.status, "failed");
  assert.equal(sendingItem.errorStatus, "interrupted");
  assert.equal(queuedItem.status, "accepted");
});

test("global failures fail remaining queued entries and retry re-queues failed items", async () => {
  let failMode = true;
  const submitted = [];
  const h = loadQueue({
    submitImpl: async ({ artworkUrl }) => {
      submitted.push(artworkUrl);
      return failMode ? { ok: false, status: "not-verified" } : { ok: true, status: "accepted" };
    }
  });

  await h.queue.enqueue([
    "https://www.pixiv.net/artworks/1",
    "https://www.pixiv.net/artworks/2"
  ]);
  await h.flush();
  assert.deepEqual(submitted, ["https://www.pixiv.net/artworks/1"]);

  let items = await h.queue.list();
  assert.ok(items.every((item) => item.status === "failed" && item.errorStatus === "not-verified"));

  failMode = false;
  const retried = await h.queue.retry();
  assert.equal(retried.retried.length, 2);
  await h.flush();

  items = await h.queue.list();
  assert.ok(items.every((item) => item.status === "accepted"));
  assert.equal(submitted.length, 3);
});

test("clear removes completed entries while preserving active ones, and cancelByOrigin isolates origins", async () => {
  let abortPixiv;
  const h = loadQueue({
    submitImpl: ({ artworkUrl, signal }) => new Promise((resolve) => {
      if (artworkUrl.includes("pixiv.net")) {
        abortPixiv = () => resolve({ ok: false, status: "permission-missing" });
        signal.addEventListener("abort", abortPixiv);
      } else {
        resolve({ ok: true, status: "accepted" });
      }
    })
  });

  await h.queue.enqueue(["https://www.pixiv.net/artworks/10", "https://www.pixiv.net/artworks/11"], {
    sourceOrigin: "https://www.pixiv.net"
  });
  await h.queue.enqueue(["https://yande.re/post/show/20"], {
    sourceOrigin: "https://yande.re"
  });
  await h.flush();

  const cancelled = await h.queue.cancelByOrigin("https://www.pixiv.net");
  assert.equal(cancelled.cancelled, 2);
  await h.flush();

  let items = await h.queue.list();
  assert.equal(items.find((i) => i.workKey === "yandere:20").status, "accepted");
  assert.equal(items.find((i) => i.workKey === "pixiv:10").status, "failed");
  assert.equal(items.find((i) => i.workKey === "pixiv:11").status, "failed");

  await h.queue.clear();
  items = await h.queue.list();
  assert.equal(items.length, 0);
});

test("history respects configured limit while keeping active entries", async () => {
  const h = loadQueue({ limit: 3 });
  await h.queue.enqueue([
    "https://www.pixiv.net/artworks/1",
    "https://www.pixiv.net/artworks/2",
    "https://www.pixiv.net/artworks/3",
    "https://www.pixiv.net/artworks/4"
  ]);
  await h.flush();
  const items = await h.queue.list();
  assert.equal(items.length, 3);
  assert.deepEqual(JSON.parse(JSON.stringify(items.map((i) => i.workKey))), ["pixiv:4", "pixiv:3", "pixiv:2"]);
});

test("tracks batch progress across enqueue/retry/clear and sanitizes/preserves title and artist", async () => {
  let resolveFirst;
  let shouldFail = true;
  const h = loadQueue({
    submitImpl: () => {
      if (!resolveFirst) {
        return new Promise((resolve) => { resolveFirst = resolve; });
      }
      return Promise.resolve(shouldFail ? { ok: false, status: "network-error" } : { ok: true, status: "accepted" });
    }
  });

  await h.queue.enqueue([
    { url: "https://www.pixiv.net/artworks/1", title: "  Spring \n  Breeze  ", artist: "  Artist\tA  " },
    { url: "https://www.pixiv.net/artworks/2", title: "Second Work", artist: "Artist B" }
  ]);
  await h.flush();

  assert.equal(h.localData.p2NazurinProgress.active, true);
  assert.equal(h.localData.p2NazurinProgress.total, 2);
  assert.equal(h.localData.p2NazurinProgress.completed, 0);
  assert.equal(h.localData.p2NazurinProgress.remaining, 2);

  resolveFirst({ ok: true, status: "accepted" });
  await h.flush();

  assert.equal(h.localData.p2NazurinProgress.active, false);
  assert.equal(h.localData.p2NazurinProgress.total, 2);
  assert.equal(h.localData.p2NazurinProgress.accepted, 1);
  assert.equal(h.localData.p2NazurinProgress.failed, 1);
  assert.equal(h.localData.p2NazurinProgress.remaining, 0);

  let list = await h.queue.list();
  const firstEntry = list.find((item) => item.workKey === "pixiv:1");
  const secondEntry = list.find((item) => item.workKey === "pixiv:2");
  assert.equal(firstEntry.title, "Spring Breeze");
  assert.equal(firstEntry.artist, "Artist A");
  assert.equal(secondEntry.title, "Second Work");
  assert.equal(secondEntry.artist, "Artist B");

  shouldFail = false;
  await h.queue.retry([secondEntry.id]);
  await h.flush();
  list = await h.queue.list();
  const retried = list.find((item) => item.workKey === "pixiv:2");
  assert.equal(retried.status, "accepted");
  assert.equal(retried.title, "Second Work");
  assert.equal(retried.artist, "Artist B");
  assert.equal(h.localData.p2NazurinProgress.accepted, 1);
  assert.equal(h.localData.p2NazurinProgress.failed, 0);

  await h.queue.clear();
  assert.equal(h.localData.p2NazurinProgress.total, 0);
  assert.equal(h.localData.p2NazurinProgress.accepted, 0);
});

test("cleans Pixiv decorated titles across legacy storage, enqueue, and direct records without altering plain # titles", async () => {
  const h = loadQueue({
    initialHistory: [
      {
        id: "old-1",
        site: "pixiv",
        workKey: "pixiv:101",
        url: "https://www.pixiv.net/artworks/101",
        title: "#女の子 花火、綺麗だね - イコモチ的插画",
        artist: "イコモチ",
        status: "accepted",
        createdAt: 1,
        updatedAt: 1
      },
      {
        id: "old-2",
        site: "pixiv",
        workKey: "pixiv:102",
        url: "https://www.pixiv.net/artworks/102",
        title: "#1 作品",
        artist: "画师乙",
        status: "accepted",
        createdAt: 2,
        updatedAt: 2
      }
    ]
  });
  await h.queue.ready;
  let list = await h.queue.list();
  assert.equal(list[0].title, "花火、綺麗だね");
  assert.equal(list[0].artist, "イコモチ");
  assert.equal(list[1].title, "#1 作品");

  await h.queue.enqueue([{ url: "https://www.pixiv.net/artworks/103", title: "#イラスト no title - 飞机云君的插画", artist: "" }]);
  await h.flush();
  await h.queue.recordDirectResult({
    url: "https://www.pixiv.net/artworks/104",
    title: "#Spring Morning - ArtistDのイラスト",
    artist: "",
    response: { ok: true, status: "accepted" }
  });
  list = await h.queue.list();
  assert.equal(list.find((item) => item.workKey === "pixiv:103").title, "no title");
  assert.equal(list.find((item) => item.workKey === "pixiv:103").artist, "飞机云君");
  assert.equal(list.find((item) => item.workKey === "pixiv:104").title, "Morning");
  assert.equal(list.find((item) => item.workKey === "pixiv:104").artist, "ArtistD");
});

test("applies item gap and periodic batch pause pacing and disables batch pause when batchSize is 0", async () => {
  const paced = loadQueue({
    gapMs: undefined,
    getPacing: () => ({ itemGapMs: 500, batchSize: 5, batchPauseMs: 3000 }),
    captureDelays: true
  });
  await paced.queue.enqueue([1, 2, 3, 4, 5, 6, 7].map((id) => `https://www.pixiv.net/artworks/${id}`));
  await paced.flush();
  assert.deepEqual(paced.recordedDelays, [500, 500, 500, 500, 3000, 500]);

  const unpaused = loadQueue({
    gapMs: undefined,
    getPacing: () => ({ itemGapMs: 500, batchSize: 0, batchPauseMs: 3000 }),
    captureDelays: true
  });
  await unpaused.queue.enqueue([11, 12, 13, 14, 15, 16, 17].map((id) => `https://www.pixiv.net/artworks/${id}`));
  await unpaused.flush();
  assert.deepEqual(unpaused.recordedDelays, [500, 500, 500, 500, 500, 500]);
});
