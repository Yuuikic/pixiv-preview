"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "../src/preview-core.js"), "utf8");

test("Shift+D retains the pinned-window batch contract and composition/repeats never submit", () => {
  const methods = source.slice(source.indexOf("    handleKeyDown("), source.indexOf("    handleViewportResize("));
  const context = vm.createContext({ document: {}, adapter: {}, nazurinEnabled: true,
    nazurinShortcutCode: "KeyD", stickyShortcutCode: "KeyS", copyShortcutCode: "KeyC", isEditableElement: () => false });
  const manager = vm.runInContext(`new (class { ${methods} })()`, context);
  const a = { workKey: "pixiv:1", ui: { root: { style: { zIndex: "1" } } } };
  const b = { workKey: "pixiv:2", ui: { root: { style: { zIndex: "2" } } } };
  manager.pinnedByWorkKey = new Map([[a.workKey, a], [b.workKey, b]]);
  manager.allWindows = () => [a, b];
  manager.topmostWindow = () => b;
  let submitted = [];
  manager.enqueueNazurin = (items) => { submitted.push(Array.from(items, (item) => item.workKey)); };
  manager.handleKeyDown({ code: "KeyD", shiftKey: true, preventDefault() {} });
  assert.deepEqual(submitted, [["pixiv:2", "pixiv:1"]]);
  manager.handleKeyDown({ code: "KeyD", preventDefault() {} });
  assert.deepEqual(submitted[1], ["pixiv:2"]);
  for (const flag of ["repeat", "isComposing", "ctrlKey", "metaKey", "altKey", "defaultPrevented"]) {
    manager.handleKeyDown({ code: "KeyD", shiftKey: true, [flag]: true, preventDefault() {} });
  }
  assert.equal(submitted.length, 2);
});

test("shared queue deduplicates by namespaced work key and tracks background batch completion", async () => {
  const methods = source.slice(source.indexOf("    enqueueNazurin("), source.indexOf("    waitForNazurinGap("));
  const submitted = [];
  const toasts = [];
  const context = vm.createContext({
    nazurinEnabled: true,
    nazurinAutoHide: false,
    NAZURIN_GLOBAL_FAILURES: new Set(["not-configured", "not-verified", "permission-missing"]),
    adapter: { nazurin: true },
    requestNazurinEnqueue: async (items) => {
      const urls = items.map((item) => item.url);
      submitted.push(...urls);
      const entries = urls.map((url, index) => ({
        id: `entry-${index}`,
        workKey: ["pixiv:42", "yandere:42", "konachan:42"][index],
        url,
        status: "queued"
      }));
      return { ok: true, enqueued: entries.map((e) => e.id), entries, duplicates: [] };
    },
    t: (key, vars) => vars ? `${key}:${JSON.stringify(vars)}` : key
  });
  const manager = vm.runInContext(`new (class { ${methods} })()`, context);
  Object.assign(manager, {
    nazurinQueueRevision: 0,
    nazurinStates: new Map(),
    submittedWorkKeys: new Set(),
    latestHistory: [],
    trackedBatch: null,
    allWindows: () => [],
    setNazurinStateForArtwork(workKey, state) { this.nazurinStates.set(workKey, { state }); },
    showNazurinToast(msg, tone) { toasts.push({ msg, tone }); },
    nazurinFailureMessage: () => "failed",
    scheduleSubmittedBadgesSync() {}
  });
  context.adapter.extractMeta = () => null;
  const works = [
    { key: "pixiv:42", url: "https://www.pixiv.net/artworks/42" },
    { key: "yandere:42", url: "https://yande.re/post/show/42" },
    { key: "konachan:42", url: "https://konachan.com/post/show/42" }
  ];
  const previews = works.map((work) => ({ work, workKey: work.key }));
  manager.enqueueNazurin([...previews, previews[2]]);
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert.deepEqual(submitted, works.map((work) => work.url));
  assert.equal(manager.trackedBatch.ids.size, 3);

  manager.syncNazurinHistory([
    { id: "entry-0", workKey: "pixiv:42", status: "accepted" },
    { id: "entry-1", workKey: "yandere:42", status: "accepted" },
    { id: "entry-2", workKey: "konachan:42", status: "accepted" }
  ]);
  assert.equal(manager.trackedBatch, null);
  assert.deepEqual([...manager.submittedWorkKeys], ["pixiv:42", "yandere:42", "konachan:42"]);
  assert.equal(toasts.at(-1).tone, "success");
  assert.match(toasts.at(-1).msg, /queueSummary/);
});

test("metadata caching is shared by adapter contract while keeping sites with the same ID separate", async () => {
  const calls = [];
  const context = vm.createContext({ metadataCache: new Map(), adapter: { async load(work) {
    calls.push(work.key); return { pages: [{ regular: work.url + '/sample.jpg' }] };
  } } });
  const method = source.slice(source.indexOf("  async function getArtworkMetadata("), source.indexOf("  function findArtworkCandidate("));
  vm.runInContext(method, context);
  for (const key of ["pixiv:42", "pixiv:42", "moebooru:yande.re:42", "moebooru:yande.re:42"]) {
    await context.getArtworkMetadata({ key, url: "https://example.test" }, {});
  }
  assert.deepEqual(calls, ["pixiv:42", "moebooru:yande.re:42"]);
});

test("preview UI actions require trusted input on adapters that declare it", () => {
  const helper = source.slice(source.indexOf("    const trusted ="), source.indexOf('    listen(document, "pointerover"'));
  const context = vm.createContext({ adapter: { requireTrustedEvents: true }, chrome: { runtime: { id: "test" } } });
  vm.runInContext(helper + "globalThis.wrap = trusted;", context);
  let calls = 0;
  const handler = context.wrap(() => { calls++; });
  handler({ isTrusted: false });
  assert.equal(calls, 0);
  handler({ isTrusted: true });
  assert.equal(calls, 1);
  context.chrome.runtime.id = undefined;
  handler({ isTrusted: true });
  assert.equal(calls, 1);
});

test("demo capabilities block copy and submission but keep the configured pin shortcut", () => {
  const methods = source.slice(source.indexOf("    handleKeyDown("), source.indexOf("    handleViewportResize("));
  const context = vm.createContext({ document: {}, adapter: { copyLink: false, nazurin: false }, nazurinEnabled: true,
    nazurinShortcutCode: "KeyD", stickyShortcutCode: "Digit7", copyShortcutCode: "KeyC", isEditableElement: () => false });
  const manager = vm.runInContext(`new (class { ${methods} })()`, context);
  let copies = 0, submissions = 0, pins = 0;
  manager.allWindows = () => [{}];
  manager.copyTopmostArtworkLink = () => copies++;
  manager.enqueueNazurin = () => submissions++;
  manager.pinHoverWindow = () => { pins++; return true; };
  for (const code of ["KeyC", "KeyD", "Digit7"]) manager.handleKeyDown({ code, preventDefault() {} });
  assert.equal(copies, 0); assert.equal(submissions, 0); assert.equal(pins, 1);
});

test("maxPreviewWidth setting normalizes bounds/steps and expands sticky constraint", () => {
  const settingsSource = fs.readFileSync(path.join(__dirname, "../src/settings.js"), "utf8");
  const ctx = vm.createContext({});
  ctx.globalThis = ctx;
  vm.runInContext(settingsSource, ctx);
  const s = ctx.PixivPreviewSettings;
  assert.equal(s.normalizeMaxPreviewWidth(undefined), 720);
  assert.equal(s.normalizeMaxPreviewWidth(100), 360);
  assert.equal(s.normalizeMaxPreviewWidth(3000), 1600);
  assert.equal(s.normalizeMaxPreviewWidth(910), 920);
  assert.equal(s.normalizeMaxPreviewWidth(1440), 1440);
});

test("updateResolution shows formatted W×H in toolbar corner and hides on degraded or missing sizes", () => {
  const methods = source.slice(source.indexOf("      updateResolution("), source.indexOf("      prefetchAdjacentPages("));
  const resolutionEl = {
    hidden: true,
    textContent: "",
    title: "",
    removeAttribute(name) { if (name === "title") this.title = ""; }
  };
  const context = vm.createContext({});
  const win = vm.runInContext(`new (class { ${methods} })()`, context);
  win.ui = { resolution: resolutionEl };
  win.metadata = { degraded: false };

  win.updateResolution({ width: 800, height: 1200, originalWidth: 2400, originalHeight: 3600 });
  assert.equal(resolutionEl.hidden, false);
  assert.equal(resolutionEl.textContent, "2400×3600");

  win.updateResolution({ width: 600, height: 900 });
  assert.equal(resolutionEl.hidden, false);
  assert.equal(resolutionEl.textContent, "600×900");

  win.updateResolution({}, { naturalWidth: 1024, naturalHeight: 768 });
  assert.equal(resolutionEl.hidden, false);
  assert.equal(resolutionEl.textContent, "1024×768");

  win.metadata.degraded = true;
  win.updateResolution({ width: 800, height: 1200 });
  assert.equal(resolutionEl.hidden, true);
  assert.equal(resolutionEl.textContent, "");
});

test("prefetchAdjacentPages preloads next and previous pages without duplicating and cancels on close", () => {
  const methods = source.slice(source.indexOf("      prefetchAdjacentPages("), source.indexOf("      async startUgoira("));
  const createdImages = [];
  const context = vm.createContext({
    document: {
      createElement(tag) {
        assert.equal(tag, "img");
        const img = {
          decoding: "",
          src: "",
          listeners: {},
          addEventListener(type, fn) { this.listeners[type] = fn; },
          removeEventListener(type, fn) { if (this.listeners[type] === fn) delete this.listeners[type]; },
          removeAttribute(name) { if (name === "src") this.src = ""; }
        };
        createdImages.push(img);
        return img;
      }
    }
  });
  const win = vm.runInContext(`new (class { ${methods} })()`, context);
  win.prefetchedUrls = new Set();
  win.prefetchImages = new Set();
  win.metadata = {
    pages: [
      { regular: "https://i.pximg.net/p0.jpg" },
      { regular: "https://i.pximg.net/p1.jpg" },
      { regular: "https://i.pximg.net/p2.jpg" },
      { regular: "https://i.pximg.net/p3.jpg" }
    ]
  };

  win.prefetchAdjacentPages(0);
  assert.deepEqual(createdImages.map((i) => i.src), ["https://i.pximg.net/p1.jpg"]);
  win.prefetchAdjacentPages(1);
  assert.deepEqual(createdImages.map((i) => i.src), [
    "https://i.pximg.net/p1.jpg",
    "https://i.pximg.net/p2.jpg",
    "https://i.pximg.net/p0.jpg"
  ]);
  // Already-prefetched URLs are not fetched again.
  win.prefetchAdjacentPages(1);
  assert.equal(createdImages.length, 3);

  win.cancelPrefetchLoads();
  assert.equal(win.prefetchImages.size, 0);
  assert.ok(createdImages.every((i) => i.src === ""));
});

test("startUgoira toggles stage loading overlay with percentage progress and clears on completion, error, or stop", async () => {
  const methods = source.slice(source.indexOf("      async startUgoira("), source.indexOf("      pageDimensions("));
  const createClassList = () => {
    const set = new Set();
    return {
      add(c) { set.add(c); },
      remove(c) { set.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (set.has(c)) set.delete(c); else set.add(c);
        } else if (force) set.add(c);
        else set.delete(c);
      },
      has(c) { return set.has(c); }
    };
  };

  function makeWindow({ loadUgoiraZip }) {
    const classes = createClassList();
    const loadingLabel = { textContent: "" };
    const status = { textContent: "quickPreview" };
    const ugoiraToggle = { hidden: true, classList: createClassList(), title: "", setAttribute() {} };
    const context = vm.createContext({
      AbortController,
      clearTimeout,
      setTimeout,
      window: { setTimeout },
      requestAnimationFrame: (fn) => fn(),
      originalUpgradeEnabled: false,
      ORIGINAL_DELAY_MS: 700,
      t: (key) => key,
      createElement: () => ({ classList: createClassList(), remove() {} }),
      adapter: { loadUgoira: async () => ({ src: "https://i.pximg.net/a.zip", frames: [{ file: "0.jpg", delay: 60 }], mimeType: "image/jpeg" }) },
      P2Ugoira: {
        loadUgoiraZip,
        createPlayer: () => ({ start() {}, toggle() {}, dispose() {} })
      }
    });
    const win = vm.runInContext(`new (class { ${methods} })()`, context);
    win.renderRevision = 1;
    win.isCurrentRender = (rev) => rev === win.renderRevision;
    win.ui = {
      root: { classList: classes },
      loadingLabel,
      status,
      imageLayer: { append() {} },
      ugoiraToggle
    };
    return { win, classes, loadingLabel, status };
  }

  // Success path: shows overlay + updates percentage in pill only, then clears overlay.
  const seenStates = [];
  const success = makeWindow({
    loadUgoiraZip: async ({ onProgress }) => {
      seenStates.push({
        loading: success.classes.has("pfp-is-loading-ugoira"),
        label: success.loadingLabel.textContent,
        status: success.status.textContent
      });
      onProgress({ loaded: 50, total: 100 });
      seenStates.push({
        loading: success.classes.has("pfp-is-loading-ugoira"),
        label: success.loadingLabel.textContent,
        status: success.status.textContent
      });
      return { width: 100, height: 100, frames: [], dispose() {} };
    }
  });
  await success.win.startUgoira({}, 1);
  assert.deepEqual(seenStates, [
    { loading: true, label: "loadingUgoira", status: "quickPreview" },
    { loading: true, label: "loadingUgoira 50%", status: "quickPreview" }
  ]);
  assert.equal(success.classes.has("pfp-is-loading-ugoira"), false);
  assert.equal(success.status.textContent, "ugoiraPreview");

  // Error path: clears overlay and shows fallback status.
  const failure = makeWindow({
    loadUgoiraZip: async () => { throw new Error("network"); }
  });
  await failure.win.startUgoira({}, 1);
  assert.equal(failure.classes.has("pfp-is-loading-ugoira"), false);
  assert.equal(failure.status.textContent, "ugoiraFailed");

  // Cancellation path via stopUgoira(): clears overlay immediately.
  let releaseZip;
  const cancelled = makeWindow({
    loadUgoiraZip: ({ signal }) => new Promise((_resolve, reject) => {
      releaseZip = () => reject(new DOMException("aborted", "AbortError"));
      signal.addEventListener("abort", releaseZip);
    })
  });
  const pending = cancelled.win.startUgoira({}, 1);
  await Promise.resolve();
  assert.equal(cancelled.classes.has("pfp-is-loading-ugoira"), true);
  cancelled.win.stopUgoira();
  assert.equal(cancelled.classes.has("pfp-is-loading-ugoira"), false);
  await pending;
});

test("syncSubmittedBadges marks only matching thumbnail anchors and cleans up when disabled or cleared", () => {
  const methods = source.slice(source.indexOf("      scheduleSubmittedBadgesSync("), source.indexOf("      // Kept for unit contract compatibility"));
  const createClassList = () => {
    const set = new Set();
    return {
      add(c) { set.add(c); },
      remove(c) { set.delete(c); },
      contains(c) { return set.has(c); }
    };
  };
  function makeAnchor(key, imageWidth) {
    const children = [];
    const img = { getBoundingClientRect: () => ({ width: imageWidth, height: imageWidth }) };
    return {
      workKey: key,
      classList: createClassList(),
      children,
      closest: () => null,
      append(node) { children.push(node); },
      querySelector(sel) { return sel === ":scope > .pfp-submitted-badge" ? children[0] || null : null; },
      querySelectorAll(sel) {
        if (sel === "img") return [img];
        if (sel === ":scope > .pfp-submitted-badge") return [...children];
        return [];
      }
    };
  }
  const thumbAnchor = makeAnchor("pixiv:1", 120);
  const textAnchor = makeAnchor("pixiv:1", 0);
  const otherAnchor = makeAnchor("pixiv:2", 120);
  const anchors = [thumbAnchor, textAnchor, otherAnchor];
  const context = vm.createContext({
    MIN_ARTWORK_SIZE_PX: 72,
    nazurinEnabled: true,
    nazurinBadgeEnabled: true,
    adapter: {
      nazurin: true,
      anchorSelector: 'a[href*="/artworks/"]',
      workFromAnchor: (a) => ({ key: a.workKey })
    },
    document: { querySelectorAll: () => anchors },
    getComputedStyle: () => ({ position: "static" }),
    createElement: (tag, className) => ({
      tag,
      className,
      setAttribute() {},
      remove() {
        for (const a of anchors) {
          const idx = a.children.indexOf(this);
          if (idx >= 0) a.children.splice(idx, 1);
        }
      }
    }),
    t: (key) => key,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    cancelAnimationFrame() {}
  });
  const manager = vm.runInContext(`new (class { ${methods} })()`, context);
  manager.badgedAnchors = new Set();
  manager.badgeSyncFrame = 0;
  manager.submittedWorkKeys = new Set(["pixiv:1"]);

  manager.syncSubmittedBadges();
  assert.equal(thumbAnchor.children.length, 1);
  assert.equal(thumbAnchor.classList.contains("pfp-has-submitted-badge"), true);
  assert.equal(textAnchor.children.length, 0);
  assert.equal(otherAnchor.children.length, 0);

  manager.clearSubmittedBadges();
  assert.equal(thumbAnchor.children.length, 0);
  assert.equal(thumbAnchor.classList.contains("pfp-has-submitted-badge"), false);
});

test("syncNazurinProgress keeps persistent in-page progress toast and transitions to completion summary across tabs", () => {
  const methods = source.slice(source.indexOf("    syncNazurinProgress("), source.indexOf("    scheduleSubmittedBadgesSync(")) +
    source.slice(source.indexOf("    showNazurinToast("), source.indexOf("    async copyTopmostArtworkLink()"));
  const appended = [];
  let timerCallback = null;
  const createClassList = () => {
    const set = new Set();
    return { add(c) { set.add(c); }, remove(c) { set.delete(c); }, has(c) { return set.has(c); } };
  };
  const context = vm.createContext({
    window: {
      setTimeout(fn) { timerCallback = fn; return 1; }
    },
    clearTimeout() { timerCallback = null; },
    requestAnimationFrame: (fn) => fn(),
    document: {
      documentElement: {
        append(node) { node.isConnected = true; appended.push(node); }
      }
    },
    createElement: (tag, className, text) => ({
      tag,
      className,
      textContent: text || "",
      dataset: {},
      isConnected: false,
      classList: createClassList(),
      setAttribute() {},
      remove() { this.isConnected = false; }
    }),
    t: (key, vars) => vars ? `${key}:${JSON.stringify(vars)}` : key
  });
  const manager = vm.runInContext(`new (class { ${methods} })()`, context);
  manager.nazurinToast = null;
  manager.nazurinToastTimer = 0;
  manager.trackedBatch = null;
  manager.activeProgress = null;
  manager.wasProgressActive = false;
  manager.suppressProgressSummary = false;
  manager.nazurinFailureMessage = () => "failed";

  manager.syncNazurinProgress({ active: true, total: 3, completed: 0, remaining: 3, accepted: 0, failed: 0 });
  assert.equal(appended.length, 1);
  assert.equal(manager.nazurinToast.dataset.tone, "progress");
  assert.equal(timerCallback, null);
  assert.match(manager.nazurinToast.textContent, /"current":1,"total":3/);

  // Updates text in place without creating a second toast element.
  manager.syncNazurinProgress({ active: true, total: 3, completed: 1, remaining: 2, accepted: 1, failed: 0 });
  assert.equal(appended.length, 1);
  assert.match(manager.nazurinToast.textContent, /"current":2,"total":3/);

  // Temporary copy toast restores progress banner once its timer expires.
  manager.showNazurinToast("linkCopied");
  assert.equal(manager.nazurinToast.dataset.tone, "neutral");
  timerCallback();
  assert.equal(manager.nazurinToast.dataset.tone, "progress");

  // Completing on another tab transitions smoothly to summary toast.
  manager.syncNazurinProgress({ active: false, total: 3, completed: 3, remaining: 0, accepted: 3, failed: 0 });
  assert.equal(manager.nazurinToast.dataset.tone, "success");
  assert.match(manager.nazurinToast.textContent, /queueSummary/);
});

test("Q and E flip pages on multi-page artworks alongside arrow keys without overriding modifiers or custom shortcuts", () => {
  const methods = source.slice(source.indexOf("    handleKeyDown("), source.indexOf("    handleViewportResize("));
  const createManager = (overrides = {}) => {
    const context = vm.createContext({
      document: {},
      adapter: {},
      nazurinEnabled: true,
      nazurinShortcutCode: "KeyD",
      stickyShortcutCode: "KeyS",
      copyShortcutCode: "KeyC",
      isEditableElement: () => false,
      ...overrides
    });
    const manager = vm.runInContext(`new (class { ${methods} })()`, context);
    const active = {
      metadata: { pages: [{}, {}, {}] },
      pageIndex: 1,
      calls: [],
      showPage(nextIndex) {
        this.calls.push(nextIndex);
        if (nextIndex >= 0 && nextIndex < this.metadata.pages.length) this.pageIndex = nextIndex;
      }
    };
    manager.activeWindow = active;
    manager.allWindows = () => [active];
    return { manager, active };
  };

  const { manager, active } = createManager();
  let prevented = 0;
  const press = (event) => manager.handleKeyDown({ preventDefault() { prevented++; }, ...event });

  press({ code: "KeyE", key: "e" });
  assert.equal(active.pageIndex, 2);
  press({ code: "KeyQ", key: "q" });
  assert.equal(active.pageIndex, 1);
  press({ code: "KeyQ", key: "q", repeat: true });
  assert.equal(active.pageIndex, 0);
  press({ key: "ArrowRight" });
  assert.equal(active.pageIndex, 1);
  press({ key: "ArrowLeft" });
  assert.equal(active.pageIndex, 0);
  assert.equal(prevented, 5);

  // Modifier keys never trigger Q/E page turning.
  for (const mod of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) {
    press({ code: "KeyE", key: "e", [mod]: true });
    press({ code: "KeyQ", key: "q", [mod]: true });
  }
  assert.equal(active.pageIndex, 0);
  assert.equal(prevented, 5);

  // Single-page artworks ignore Q/E and do not preventDefault.
  active.metadata = { pages: [{}] };
  active.calls.length = 0;
  press({ code: "KeyE", key: "e" });
  press({ code: "KeyQ", key: "q" });
  assert.deepEqual(active.calls, []);
  assert.equal(prevented, 5);

  // Custom shortcuts bound to KeyQ/KeyE take precedence even on key repeat.
  const custom = createManager({ stickyShortcutCode: "KeyQ", copyShortcutCode: "KeyE" });
  let pins = 0;
  let copies = 0;
  custom.manager.pinHoverWindow = () => { pins++; return true; };
  custom.manager.copyTopmostArtworkLink = () => { copies++; };
  custom.manager.handleKeyDown({ code: "KeyQ", key: "q", preventDefault() {} });
  custom.manager.handleKeyDown({ code: "KeyQ", key: "q", repeat: true, preventDefault() {} });
  custom.manager.handleKeyDown({ code: "KeyE", key: "e", preventDefault() {} });
  custom.manager.handleKeyDown({ code: "KeyE", key: "e", repeat: true, preventDefault() {} });
  assert.equal(pins, 1);
  assert.equal(copies, 1);
  assert.deepEqual(custom.active.calls, []);
});

test("Escape closes only a topmost unpinned window instead of hiding all windows, and hides all when topmost is pinned", () => {
  const methods =
    source.slice(source.indexOf("      updateTopmostHighlight("), source.indexOf("      scheduleBookmarkSync(")) +
    source.slice(source.indexOf("      allWindows("), source.indexOf("      scheduleAutoArrange(")) +
    source.slice(source.indexOf("      topmostWindow("), source.indexOf("      enqueueNazurin(")) +
    source.slice(source.indexOf("      handleKeyDown("), source.indexOf("      handleViewportResize("));

  const createClassList = () => {
    const set = new Set();
    return {
      add(...names) { for (const name of names) set.add(name); },
      remove(...names) { for (const name of names) set.delete(name); },
      toggle(name, force) {
        if (force === undefined) {
          if (set.has(name)) set.delete(name); else set.add(name);
        } else if (force) set.add(name);
        else set.delete(name);
      },
      has(name) { return set.has(name); }
    };
  };

  const makeWindow = (workKey, zIndex, sticky) => {
    const classes = createClassList();
    classes.add("pfp-is-visible");
    return {
      workKey,
      sticky,
      closed: false,
      sourceAnchor: {},
      sourceImage: {},
      work: { key: workKey },
      nazurinState: "idle",
      nazurinMessage: "",
      ui: {
        root: {
          style: { zIndex: String(zIndex) },
          classList: classes,
          attributes: {},
          setAttribute(name, value) { this.attributes[name] = value; }
        }
      },
      close() {
        this.closed = true;
        this.ui.root.classList.remove("pfp-is-visible", "pfp-is-topmost");
      },
      setNazurinState() {},
      syncBookmarkState() {},
      applyOriginalSetting() {},
      clampToViewport() {}
    };
  };

  const createManager = () => {
    let nextTimerId = 1;
    const context = vm.createContext({
      document: {},
      adapter: {},
      nazurinEnabled: false,
      nazurinShortcutCode: "KeyD",
      stickyShortcutCode: "KeyS",
      copyShortcutCode: "KeyC",
      ESCAPE_RESTORE_WINDOW_MS: 10000,
      isEditableElement: () => false,
      clearTimeout() {},
      window: { setTimeout: () => nextTimerId++ }
    });
    const manager = vm.runInContext(`new (class { ${methods} })()`, context);
    Object.assign(manager, {
      hoverCandidate: null,
      hoverTimer: 0,
      hoverWindow: null,
      pinnedByWorkKey: new Map(),
      activeWindow: null,
      leaveWindow: null,
      escapeHistory: null,
      escapeHistoryTimer: 0,
      nazurinStates: new Map(),
      clearLeaveTimer() {},
      scheduleAutoArrange() {}
    });
    return manager;
  };

  // Case 1: Unpinned hover window is on top of pinned windows -> first Esc closes only the unpinned window.
  const m1 = createManager();
  const pinnedA = makeWindow("pixiv:1", 10, true);
  const pinnedB = makeWindow("pixiv:2", 20, true);
  const hoverC = makeWindow("pixiv:3", 30, false);
  m1.pinnedByWorkKey.set(pinnedA.workKey, pinnedA);
  m1.pinnedByWorkKey.set(pinnedB.workKey, pinnedB);
  m1.hoverWindow = hoverC;
  m1.hoverCandidate = { anchor: {}, workKey: "pixiv:99" };
  m1.hoverTimer = 42;
  m1.activeWindow = hoverC;
  m1.updateTopmostHighlight();

  let prevented = 0;
  m1.handleKeyDown({ key: "Escape", preventDefault() { prevented++; } });
  assert.equal(prevented, 1);
  assert.equal(hoverC.closed, true);
  assert.equal(m1.hoverWindow, null);
  assert.equal(m1.hoverTimer, 0);
  assert.equal(m1.hoverCandidate, null);
  assert.equal(m1.escapeHistory, null);
  assert.equal(pinnedA.closed, false);
  assert.equal(pinnedB.closed, false);
  assert.equal(pinnedA.ui.root.classList.has("pfp-is-visible"), true);
  assert.equal(pinnedB.ui.root.classList.has("pfp-is-visible"), true);
  assert.equal(m1.activeWindow, pinnedB);
  assert.equal(pinnedB.ui.root.classList.has("pfp-is-topmost"), true);

  // Second Esc (now topmost is pinned) hides all remaining pinned windows, and third Esc restores them.
  m1.handleKeyDown({ key: "Escape", preventDefault() { prevented++; } });
  assert.equal(prevented, 2);
  assert.ok(m1.escapeHistory);
  assert.equal(m1.allWindows().length, 0);
  assert.equal(pinnedA.ui.root.classList.has("pfp-is-visible"), false);
  assert.equal(pinnedB.ui.root.classList.has("pfp-is-visible"), false);

  m1.handleKeyDown({ key: "Escape", preventDefault() { prevented++; } });
  assert.equal(prevented, 3);
  assert.equal(m1.escapeHistory, null);
  assert.equal(m1.allWindows().length, 2);
  assert.equal(pinnedA.ui.root.classList.has("pfp-is-visible"), true);
  assert.equal(pinnedB.ui.root.classList.has("pfp-is-visible"), true);

  // Case 2: Only an unpinned hover window exists -> Esc closes it without creating escapeHistory.
  const m2 = createManager();
  const hoverOnly = makeWindow("pixiv:4", 10, false);
  m2.hoverWindow = hoverOnly;
  m2.activeWindow = hoverOnly;
  m2.handleKeyDown({ key: "Escape", preventDefault() {} });
  assert.equal(hoverOnly.closed, true);
  assert.equal(m2.hoverWindow, null);
  assert.equal(m2.escapeHistory, null);

  // Case 3: A pinned window is on top of an unpinned hover window -> Esc hides all windows as before.
  const m3 = createManager();
  const hoverUnder = makeWindow("pixiv:5", 10, false);
  const pinnedTop = makeWindow("pixiv:6", 20, true);
  m3.hoverWindow = hoverUnder;
  m3.pinnedByWorkKey.set(pinnedTop.workKey, pinnedTop);
  m3.activeWindow = pinnedTop;
  m3.handleKeyDown({ key: "Escape", preventDefault() {} });
  assert.equal(hoverUnder.closed, false);
  assert.equal(pinnedTop.closed, false);
  assert.ok(m3.escapeHistory);
  assert.equal(m3.allWindows().length, 0);
});
