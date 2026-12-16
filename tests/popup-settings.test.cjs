"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");

function harness({ surface = "popup/popup.html", preference, enabledOrigins = [], host = "https://nazurin.example/", history = [] } = {}) {
  const elements = new Map();
  function makeNode(tag = "div") {
    const events = {};
    const children = [];
    return {
      tagName: tag,
      value: "", checked: false, disabled: false, hidden: false, textContent: "", dataset: {}, title: "",
      children,
      classList: { add() {}, remove() {}, contains() { return false; } },
      setAttribute() {},
      append(...nodes) { children.push(...nodes); },
      addEventListener(name, callback) { (events[name] ||= []).push(callback); },
      async emit(name) { for (const callback of events[name] || []) await callback({}); }
    };
  }
  for (const [, id] of read(surface).matchAll(/\bid="([^"]+)"/g)) {
    elements.set(id, makeNode());
  }
  const changes = [], writes = [], removedPermissions = [], messages = [];
  const sync = preference === undefined ? {} : { nazurinKonachanNetToCom: preference };
  const local = {
    nazurinApiHost: host, p2EnabledSiteOrigins: enabledOrigins,
    nazurinApiToken: "test:token", nazurinConnectionVerified: true,
    p2NazurinHistory: JSON.parse(JSON.stringify(history))
  };
  const rows = [
    ["nazurin-shortcut"],
    ["nazurin-auto-hide"],
    ["nazurin-submitted-badge"],
    ["nazurin-item-gap", "nazurin-batch-size", "nazurin-batch-pause"]
  ].map((ids) => {
    const row = {
      dataset: {},
      querySelector() { return elements.get(ids[0]); },
      querySelectorAll() { return ids.map((id) => elements.get(id)).filter(Boolean); }
    };
    for (const id of ids) {
      if (elements.has(id)) elements.get(id).closest = () => row;
    }
    return row;
  });
  const context = vm.createContext({
    URL, setTimeout() { return 1; }, clearTimeout() {},
    window: { setTimeout() { return 1; } },
    document: {
      createElement: (tag) => makeNode(tag),
      getElementById(id) {
        if (["open-options", "start-setup"].includes(id) && !elements.has(id)) return null;
        assert.ok(elements.has(id), id);
        return elements.get(id);
      },
      querySelectorAll(selector) {
        if (selector === "[data-nazurin-dependent]") return rows;
        return [];
      }
    },
    chrome: {
      permissions: { async remove(details) { removedPermissions.push(JSON.parse(JSON.stringify(details))); return true; } },
      runtime: {
        getManifest() { return { version: "1.1.1" }; },
        async sendMessage(message) {
          messages.push(JSON.parse(JSON.stringify(message)));
          return { ok: true };
        }
      },
      storage: {
        sync: {
          async get(defaults) {
            return { ...defaults, ...sync };
          },
          async set(values) {
            writes.push(JSON.parse(JSON.stringify(values)));
            Object.assign(sync, values);
            for (const callback of changes) {
              await callback(Object.fromEntries(Object.entries(values).map(([key, value]) =>
                [key, { newValue: value }])), "sync");
            }
          }
        },
        local: { async remove(keys) { for (const key of keys) delete local[key]; }, async get(defaults) {
          if (Array.isArray(defaults)) return Object.fromEntries(defaults.map((key) => [key, local[key]]));
          return { ...defaults, ...local };
        } },
        onChanged: { addListener(callback) { changes.push(callback); } }
      }
    },
    P2I18n: { t: (key) => key, localizeDocument() {} }
  });
  vm.runInContext(read("src/settings.js"), context);
  vm.runInContext(read("popup/popup.js"), context);
  return {
    elements, writes, local, removedPermissions, messages,
    async flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
  };
}

test("both settings surfaces load and reset without a Konachan switch or credential changes", async () => {
  for (const surface of ["popup/popup.html", "options/options.html"]) {
    assert.doesNotMatch(read(surface), /konachan-net-to-com|konachanNetToCom/);
    const h = harness({ surface, preference: false });
    await h.flush();
    assert.equal(h.elements.get("nazurin-shortcut").disabled, false);
    assert.equal(h.elements.get("nazurin-submitted-badge").checked, true);
    assert.equal(h.elements.get("nazurin-item-gap").value, "500");
    assert.equal(h.elements.get("nazurin-batch-size").value, "5");
    assert.equal(h.elements.get("nazurin-batch-pause").value, "3000");
    assert.equal(h.elements.get("nazurin-batch-pause").disabled, false);

    h.elements.get("nazurin-batch-size").value = "0";
    await h.elements.get("nazurin-batch-size").emit("change");
    assert.equal(h.elements.get("nazurin-batch-pause").disabled, true);
    h.elements.get("nazurin-item-gap").value = "40";
    await h.elements.get("nazurin-item-gap").emit("change");
    assert.equal(h.elements.get("nazurin-item-gap").value, "100");
    await h.flush();

    const credentials = { ...h.local };
    await h.elements.get("reset-button").emit("click"); await h.flush();
    assert.deepEqual(h.local, credentials);
    assert.equal(h.elements.get("max-width-number").value, "720");
    assert.equal(h.elements.get("max-width-range").value, "720");
    assert.equal(h.elements.get("nazurin-submitted-badge").checked, true);
    assert.equal(h.elements.get("nazurin-item-gap").value, "500");
    assert.equal(h.elements.get("nazurin-batch-size").value, "5");
    assert.equal(h.elements.get("nazurin-batch-pause").value, "3000");
    assert.equal(h.elements.get("nazurin-batch-pause").disabled, false);
    assert.ok(h.writes.length > 0);
    assert.ok(h.writes.some((values) => values.maxPreviewWidthPx === 720));
    assert.ok(h.writes.some((values) => values.nazurinSubmittedBadge === true));
    assert.ok(h.writes.some((values) => values.nazurinItemGapMs === 500 && values.nazurinBatchSize === 5 && values.nazurinBatchPauseMs === 3000));
    assert.ok(h.writes.every((values) => !Object.keys(values).some((key) =>
      ["nazurinKonachanNetToCom", "nazurinApiHost", "nazurinApiToken", "nazurinConnectionVerified"].includes(key))));
  }
});

test("clearing Nazurin releases only server access and preserves an enabled website's grant", async () => {
  for (const shared of [false, true]) {
    const h = harness({ host: "https://yande.re/nazurin/", enabledOrigins: shared ? ["https://yande.re"] : [] });
    await h.flush();
    await h.elements.get("nazurin-clear").emit("click"); await h.flush();
    assert.equal(h.local.nazurinApiHost, undefined);
    assert.equal(h.local.nazurinApiToken, undefined);
    assert.deepEqual(h.local.p2EnabledSiteOrigins, shared ? ["https://yande.re"] : []);
    assert.deepEqual(h.removedPermissions, shared ? [] : [{ origins: ["https://yande.re/*"] }]);
  }
});

test("renders recent Nazurin history with title, artist, timestamp, and wires retry, retry-all, and clear actions", async () => {
  const now = Date.now();
  const h = harness({
    history: [
      { id: "h-1", site: "pixiv", workKey: "pixiv:42", url: "https://www.pixiv.net/artworks/42", title: "Sunset Sky", artist: "Artist A", createdAt: now, updatedAt: now, status: "failed", errorStatus: "network-error", errorMessage: "" },
      { id: "h-2", site: "twitter", workKey: "twitter:99", url: "https://twitter.com/artist/status/99", title: "", artist: "@artist", createdAt: now, updatedAt: now, status: "accepted", errorStatus: null, errorMessage: "" }
    ]
  });
  await h.flush();
  assert.equal(h.elements.get("nazurin-history-count").hidden, false);
  assert.equal(h.elements.get("nazurin-history-count").textContent, "2");
  assert.equal(h.elements.get("nazurin-retry-all").hidden, false);
  assert.equal(h.elements.get("nazurin-clear-history").hidden, false);
  assert.equal(h.elements.get("nazurin-history-empty").hidden, true);
  assert.equal(h.elements.get("nazurin-history-list").children.length, 2);

  const failedItem = h.elements.get("nazurin-history-list").children[0];
  const info = failedItem.children[1];
  const header = info.children[0];
  const submeta = info.children[1];
  assert.equal(header.children[1].textContent, "Sunset Sky - Artist A");
  assert.equal(submeta.children[0].textContent, "#42");
  assert.match(submeta.children[1].textContent, /^\d{2}:\d{2}$/);
  assert.match(submeta.children[1].title, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

  const twitterItem = h.elements.get("nazurin-history-list").children[1];
  const twitterInfo = twitterItem.children[1];
  assert.equal(twitterInfo.children[0].children[1].textContent, "@artist / 99");
  assert.equal(twitterInfo.children[1].children[0].textContent, "@artist");

  const retryButton = failedItem.children.at(-1);
  await retryButton.emit("click");
  await h.elements.get("nazurin-retry-all").emit("click");
  await h.elements.get("nazurin-clear-history").emit("click");
  await h.flush();
  assert.deepEqual(h.messages, [
    { type: "p2-nazurin-retry", ids: ["h-1"] },
    { type: "p2-nazurin-retry", ids: null },
    { type: "p2-nazurin-clear-history" }
  ]);
});
