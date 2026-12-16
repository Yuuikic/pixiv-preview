"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const read = (file) => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const source = read("src/preview-core.js");
const method = source.slice(source.indexOf("    syncNazurinHistory("), source.indexOf("    scheduleSubmittedBadgesSync("));

test("auto-hide closes only matching artworks after accepted responses and remains off by default", async () => {
  for (const [enabled, status, expected] of [
    [false, "accepted", []],
    [true, "accepted", ["pixiv:123"]],
    [true, "failed", []],
    [true, "queued", []]
  ]) {
    const context = vm.createContext({
      nazurinAutoHide: enabled,
      NAZURIN_GLOBAL_FAILURES: new Set(),
      t: (key) => key
    });
    const manager = vm.runInContext(`new (class { ${method} })()`, context);
    Object.assign(manager, {
      nazurinStates: new Map(),
      submittedWorkKeys: new Set(),
      latestHistory: [],
      trackedBatch: { ids: new Set(["entry-1"]), accepted: 0, failed: 0, skipped: 0, lastError: "", globalError: "" },
      nazurinFailureMessage: () => "failed",
      showNazurinToast() {},
      scheduleSubmittedBadgesSync() {},
      allWindows: () => [{ workKey: "pixiv:123", setNazurinState() {} }, { workKey: "pixiv:456", setNazurinState() {} }]
    });
    const closed = [];
    manager.closeWindow = (preview) => closed.push(preview.workKey);
    manager.syncNazurinHistory([{ id: "entry-1", workKey: "pixiv:123", status, errorStatus: status === "failed" ? "network-error" : null }]);
    assert.deepEqual(closed, expected);
  }
  const context = vm.createContext({});
  vm.runInContext(read("src/settings.js"), context);
  assert.equal(context.PixivPreviewSettings.DEFAULT_NAZURIN_AUTO_HIDE, false);
  assert.equal(context.PixivPreviewSettings.DEFAULT_NAZURIN_BADGE, true);
});

test("dependent controls unlock only for a valid saved Host and Token", () => {
  const source = read("popup/popup.js");
  const helper = source.slice(source.indexOf("  function updateNazurinDependencies("), source.indexOf("  for (const tip"));
  const controls = [{}, {}, {}];
  const rows = controls.map((control) => ({ dataset: {}, querySelector: () => control }));
  const context = vm.createContext({ URL, document: { querySelectorAll: () => rows },
    nazurinShortcut: { classList: { remove() {} } }, updateShortcutUi() {} });
  vm.runInContext(read("src/settings.js"), context);
  vm.runInContext("const settings = PixivPreviewSettings;" + helper, context);
  for (const [host, token, locked] of [["", "", true], ["https://example.com", "", true],
    ["https://example.com", "token", false], ["", "", true]]) {
    context.updateNazurinDependencies(host, token);
    assert.equal(controls[0].disabled, locked);
    assert.equal(controls[1].disabled, locked);
    assert.equal(controls[2].disabled, locked);
  }
  for (const file of ["popup/popup.html", "options/options.html"]) {
    const html = read(file);
    assert.ok(html.indexOf('for="copy-shortcut"') < html.indexOf('for="nazurin-shortcut"'));
    assert.match(html, /data-i18n="configureNazurinFirst"/);
  }
});
