"use strict";

importScripts("settings.js", "nazurin-sites.js", "site-access.js", "nazurin-queue.js");

const settings = globalThis.PixivPreviewSettings;
const sites = globalThis.P2NazurinSites;
const siteAccess = globalThis.P2SiteAccess;
const activePageRequests = new Map();
const activeUgoiraRequests = new Map();
const activeNazurinRequests = new Map();
const UPGRADE_GUIDE_SHOWN_KEY = "p2V120GuideShown";
let badgeClearTimer = 0;

function updateActionBadge(progress) {
  if (badgeClearTimer) {
    clearTimeout(badgeClearTimer);
    badgeClearTimer = 0;
  }
  const action = chrome.action;
  if (!action?.setBadgeText) return;
  try {
    if (progress?.active && progress.remaining > 0) {
      void action.setBadgeText({ text: String(progress.remaining) })?.catch?.(() => {});
      void action.setBadgeBackgroundColor?.({ color: "#008fe8" })?.catch?.(() => {});
      void action.setBadgeTextColor?.({ color: "#ffffff" })?.catch?.(() => {});
    } else if (progress && progress.failed > 0) {
      void action.setBadgeText({ text: String(progress.failed) })?.catch?.(() => {});
      void action.setBadgeBackgroundColor?.({ color: "#dc3f55" })?.catch?.(() => {});
      void action.setBadgeTextColor?.({ color: "#ffffff" })?.catch?.(() => {});
    } else if (progress && progress.accepted > 0) {
      void action.setBadgeText({ text: "✓" })?.catch?.(() => {});
      void action.setBadgeBackgroundColor?.({ color: "#18a96b" })?.catch?.(() => {});
      void action.setBadgeTextColor?.({ color: "#ffffff" })?.catch?.(() => {});
      badgeClearTimer = setTimeout(() => {
        badgeClearTimer = 0;
        try { void chrome.action?.setBadgeText?.({ text: "" })?.catch?.(() => {}); } catch { /* ignore */ }
      }, 4000);
    } else {
      void action.setBadgeText({ text: "" })?.catch?.(() => {});
    }
  } catch { /* Ignore action badge unavailability in constrained contexts. */ }
}

const nazurinPacing = {
  itemGapMs: settings.DEFAULT_NAZURIN_ITEM_GAP_MS,
  batchSize: settings.DEFAULT_NAZURIN_BATCH_SIZE,
  batchPauseMs: settings.DEFAULT_NAZURIN_BATCH_PAUSE_MS
};

function applyNazurinPacing(stored = {}) {
  if (Object.prototype.hasOwnProperty.call(stored, settings.NAZURIN_ITEM_GAP_MS_STORAGE_KEY)) {
    nazurinPacing.itemGapMs = settings.normalizeNazurinItemGapMs(
      stored[settings.NAZURIN_ITEM_GAP_MS_STORAGE_KEY]
    );
  }
  if (Object.prototype.hasOwnProperty.call(stored, settings.NAZURIN_BATCH_SIZE_STORAGE_KEY)) {
    nazurinPacing.batchSize = settings.normalizeNazurinBatchSize(
      stored[settings.NAZURIN_BATCH_SIZE_STORAGE_KEY]
    );
  }
  if (Object.prototype.hasOwnProperty.call(stored, settings.NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY)) {
    nazurinPacing.batchPauseMs = settings.normalizeNazurinBatchPauseMs(
      stored[settings.NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY]
    );
  }
}

try {
  Promise.resolve(chrome.storage?.sync?.get?.([
    settings.NAZURIN_ITEM_GAP_MS_STORAGE_KEY,
    settings.NAZURIN_BATCH_SIZE_STORAGE_KEY,
    settings.NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY
  ])).then((stored) => {
    if (stored && typeof stored === "object") applyNazurinPacing(stored);
  }).catch(() => {});
  chrome.storage?.onChanged?.addListener?.((changes, areaName) => {
    if (areaName !== "sync" || !changes) return;
    const next = {};
    for (const key of [
      settings.NAZURIN_ITEM_GAP_MS_STORAGE_KEY,
      settings.NAZURIN_BATCH_SIZE_STORAGE_KEY,
      settings.NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY
    ]) {
      if (Object.prototype.hasOwnProperty.call(changes, key)) {
        next[key] = changes[key]?.newValue;
      }
    }
    applyNazurinPacing(next);
  });
} catch { /* Ignore storage sync unavailability in constrained test mocks. */ }

const nazurinQueue = globalThis.P2NazurinQueue.create({
  storage: chrome.storage.local,
  getPacing: () => nazurinPacing,
  onProgressChange: updateActionBadge,
  submit: ({ artworkUrl, sourceUrl, signal }) => performNazurinRequest({
    artworkUrl,
    sourceUrl,
    testOnly: false,
    signal
  })
});

function compareVersions(left, right) {
  if (typeof left !== "string" || !/^\d+(?:\.\d+){0,3}$/.test(left)) return NaN;
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let i = 0; i < 4; i += 1) {
    const difference = (a[i] || 0) - (b[i] || 0);
    if (difference) return difference;
  }
  return 0;
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const version = chrome.runtime.getManifest().version;
  // Cover users who skip 1.2.0 and update straight from a legacy release later.
  const upgradingFromLegacy = details.reason === "update" &&
    compareVersions(details.previousVersion, "1.1.1") <= 0 && compareVersions(version, "1.2.0") >= 0;
  if (details.reason !== "install" && !upgradingFromLegacy) return;
  try {
    if (upgradingFromLegacy) {
      const stored = await chrome.storage.local.get(UPGRADE_GUIDE_SHOWN_KEY);
      if (stored[UPGRADE_GUIDE_SHOWN_KEY] === true) return;
      // Reuse the guide's restart flag without changing preferences or credentials.
      await chrome.storage.local.set({ p2SetupRestartRequested: true });
    }
    await chrome.runtime.openOptionsPage();
    // Record opening, not completion: closing or skipping must not cause another
    // automatic tab on a later upgrade. Failed opens remain retryable.
    if (compareVersions(version, "1.2.0") >= 0) {
      await chrome.storage.local.set({ [UPGRADE_GUIDE_SHOWN_KEY]: true });
    }
  } catch (error) {
    console.error("P2 setup could not be opened", error);
  }
});

// Dynamic registrations persist across browser restarts; reconcile on worker
// startup, updates and permission changes. Optional grants require persisted opt-in.
const syncSiteAccess = () => siteAccess.sync().catch((error) => console.error("P2 site registration failed", error));
if (chrome.scripting) {
  void syncSiteAccess();
  chrome.runtime.onStartup?.addListener(syncSiteAccess);
  chrome.runtime.onInstalled.addListener(syncSiteAccess);
  chrome.permissions.onAdded.addListener(syncSiteAccess);
  chrome.permissions.onRemoved.addListener(() => {
    // Cancel in-flight work whose source was revoked, before broadcasting stop.
    for (const registry of [activePageRequests, activeUgoiraRequests, activeNazurinRequests]) {
      for (const controller of registry.values()) {
        if (controller.sourceUrl) void siteAccess.isEnabled(controller.sourceUrl).then((enabled) => { if (!enabled) controller.abort(); });
      }
    }
    void nazurinQueue.list().then((items) => {
      const origins = new Set(items
        .filter((item) => item.sourceOrigin && (item.status === "queued" || item.status === "sending"))
        .map((item) => item.sourceOrigin));
      for (const origin of origins) {
        void siteAccess.isEnabled(origin).then((enabled) => { if (!enabled) void nazurinQueue.cancelByOrigin(origin); });
      }
    }).catch(() => {});
    void syncSiteAccess().then(async () => {
      // Tab IDs are available without the broad tabs permission. This message
      // makes already-injected sessions recheck access and dispose themselves.
      for (const tab of await chrome.tabs.query({})) {
        chrome.tabs.sendMessage(tab.id, { type: "p2-site-access-changed" }).catch(() => {});
      }
    }).catch(() => {});
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return undefined;
  if (["p2-site-prepare", "p2-site-cancel", "p2-site-enable", "p2-site-disable", "p2-site-list"].includes(message.type)) {
    if (!isTrustedExtensionSender(sender)) return undefined;
    const task = message.type === "p2-site-prepare" ? siteAccess.prepareRequest(message.origin, message.requestId) :
      message.type === "p2-site-cancel" ? siteAccess.cancelRequest(message.origin, message.requestId) :
      message.type === "p2-site-list" ? siteAccess.list() :
      siteAccess.setEnabled(message.origin, message.type === "p2-site-enable");
    task.then((result) => {
      if (message.type === "p2-site-disable") abortSiteRequests(message.origin);
      sendResponse(result);
    }, () => sendResponse({ ok: false, status: "site-access-failed" }));
    return true;
  }
  if (message.type === "pfp-nazurin-test") return handleMessage(message, sender, sendResponse);
  if (["p2-nazurin-history", "p2-nazurin-retry", "p2-nazurin-clear-history"].includes(message.type)) {
    if (!isTrustedExtensionSender(sender)) return undefined;
    const task = message.type === "p2-nazurin-history"
      ? nazurinQueue.list().then((items) => ({ ok: true, items }))
      : message.type === "p2-nazurin-clear-history"
        ? nazurinQueue.clear()
        : handleNazurinRetry(message.ids);
    task.then(sendResponse, () => sendResponse(nazurinFailure("operation-failed")));
    return true;
  }
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !sites.scriptsForUrl(sender.url)) return undefined;
  if (message.type === "p2-site-status") {
    siteAccess.isEnabled(sender.url).then((enabled) => sendResponse({ enabled }), () => sendResponse({ enabled: false }));
    return true;
  }
  if (!["p2-nazurin-enqueue", "pfp-nazurin-link-submit", "pfp-nazurin-status", "pfp-nazurin-twitter-submit", "pfp-cancel-pages",
    "pfp-cancel-ugoira", "pfp-cancel-nazurin", "pfp-nazurin-submit", "pfp-get-pages", "pfp-get-ugoira-meta"].includes(message.type)) return undefined;
  const pixiv = isTrustedPixivSender(sender);
  const twitter = isTrustedTwitterSender(sender);
  const pixivision = isTrustedPixivisionSender(sender);
  const board = sites.isBoardSourceUrl(sender.url);
  const allowed = message.type === "pfp-nazurin-status" ||
    (message.type === "p2-nazurin-enqueue" && (pixiv || twitter || pixivision || board)) ||
    (message.type === "pfp-nazurin-link-submit" && board) ||
    (message.type === "pfp-nazurin-twitter-submit" && twitter) ||
    (message.type === "pfp-nazurin-submit" && (pixiv || pixivision)) ||
    (["pfp-get-pages", "pfp-cancel-pages", "pfp-get-ugoira-meta", "pfp-cancel-ugoira"].includes(message.type) && pixiv) ||
    (message.type === "pfp-cancel-nazurin" && (pixiv || twitter || pixivision || board));
  if (!allowed) return undefined;
  // Authorize each message as well as script injection. An old content script
  // must lose access immediately when a site is disabled or its grant revoked.
  siteAccess.isEnabled(sender.url).then((enabled) => {
    if (!enabled) {
      sendResponse(message.type === "pfp-nazurin-status" ? { configured: false, verified: false } : nazurinFailure("permission-missing"));
    } else if (handleMessage(message, sender, sendResponse) === undefined) sendResponse(undefined);
  }).catch(() => sendResponse(nazurinFailure("permission-missing")));
  return true;
});

function handleMessage(message, sender, sendResponse) {
  if (!message || typeof message !== "object") return undefined;

  if (message.type === "pfp-nazurin-test") {
    if (!isTrustedExtensionSender(sender)) return undefined;
    handleNazurinRequest({ requestId: message.requestId, testOnly: true }, sendResponse);
    return true;
  }

  const pixivSender = isTrustedPixivSender(sender);
  const twitterSender = isTrustedTwitterSender(sender);
  const pixivisionSender = isTrustedPixivisionSender(sender);
  const boardSender = sender.id === chrome.runtime.id && sender.frameId === 0 &&
    sites.isBoardSourceUrl(sender.url);

  if (message.type === "p2-nazurin-enqueue") {
    handleNazurinEnqueue(message, sender).then(sendResponse, () => sendResponse(nazurinFailure("network-error")));
    return true;
  }

  if (message.type === "pfp-nazurin-link-submit") {
    if (!boardSender) return undefined;
    handleNazurinRequest({
      sourceUrl: sender.url, linkUrl: message.url, requestId: message.requestId, testOnly: false, boardLink: true
    }, sendResponse);
    return true;
  }

  if (message.type === "pfp-nazurin-status" && boardSender) {
    getNazurinStatus().then(sendResponse, () => sendResponse({ configured: false, verified: false }));
    return true;
  }
  if (message.type === "pfp-cancel-nazurin" && boardSender) {
    cancelRequest(activeNazurinRequests, message.requestId);
    return undefined;
  }
  if (!pixivSender && !twitterSender && !pixivisionSender) return undefined;

  if (message.type === "pfp-nazurin-twitter-submit") {
    if (!twitterSender) return undefined;
    handleNazurinRequest({
      sourceUrl: sender.url,
      tweetUrl: message.tweetUrl,
      requestId: message.requestId,
      testOnly: false
    }, sendResponse);
    return true;
  }

  if (message.type === "pfp-nazurin-status") {
    getNazurinStatus().then(sendResponse, () => sendResponse({ configured: false, verified: false }));
    return true;
  }

  if (message.type === "pfp-cancel-pages") {
    if (!pixivSender) return undefined;
    cancelRequest(activePageRequests, message.requestId);
    return undefined;
  }

  if (message.type === "pfp-cancel-ugoira") {
    if (!pixivSender) return undefined;
    cancelRequest(activeUgoiraRequests, message.requestId);
    return undefined;
  }

  if (message.type === "pfp-cancel-nazurin") {
    cancelRequest(activeNazurinRequests, message.requestId);
    return undefined;
  }

  if (message.type === "pfp-nazurin-submit") {
    if (!pixivSender && !pixivisionSender) return undefined;
    handleNazurinRequest({
      sourceUrl: sender.url,
      illustId: message.illustId,
      requestId: message.requestId,
      testOnly: false
    }, sendResponse);
    return true;
  }

  if (!pixivSender || !["pfp-get-pages", "pfp-get-ugoira-meta"].includes(message.type)) return undefined;

  const illustId = normalizeIllustId(message.illustId);
  const requestId = normalizeRequestId(message.requestId);
  if (!illustId || !requestId) {
    sendResponse({ ok: false, error: "invalid-request" });
    return undefined;
  }

  const isUgoira = message.type === "pfp-get-ugoira-meta";
  const registry = isUgoira ? activeUgoiraRequests : activePageRequests;
  const controller = new AbortController();
  controller.sourceUrl = sender.url;
  registry.set(requestId, controller);
  (isUgoira ? fetchUgoiraMeta(illustId, controller.signal) : fetchPages(illustId, controller.signal))
    .then((payload) => sendResponse({ ok: true, payload }))
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error?.name === "AbortError" ? "aborted" : "request-failed"
      });
    })
    .finally(() => deleteIfCurrent(registry, requestId, controller));

  return true;
}

async function handleNazurinRequest({ sourceUrl, illustId, tweetUrl, linkUrl, requestId, testOnly, boardLink = false }, sendResponse) {
  const normalizedRequestId = normalizeRequestId(requestId);
  const artworkUrl = testOnly ? null : boardLink ? sites.targetUrl(linkUrl) : tweetUrl !== undefined
    ? normalizeTweetUrl(tweetUrl)
    : normalizeIllustId(illustId) && `https://www.pixiv.net/artworks/${illustId}`;
  if (!normalizedRequestId || (!testOnly && !artworkUrl)) {
    sendResponse(nazurinFailure(boardLink && normalizedRequestId ? "unsupported-url" : "invalid-response"));
    return;
  }

  const controller = new AbortController();
  controller.sourceUrl = sourceUrl;
  activeNazurinRequests.set(normalizedRequestId, controller);
  try {
    const result = await performNazurinRequest({
      artworkUrl,
      sourceUrl,
      testOnly,
      signal: controller.signal
    });
    if (!testOnly) {
      let origin = null;
      try { origin = sourceUrl ? new URL(sourceUrl).origin : null; } catch { origin = null; }
      void nazurinQueue.recordDirectResult({ url: artworkUrl, sourceOrigin: origin, response: result });
    }
    sendResponse(result);
  } catch {
    sendResponse(nazurinFailure("network-error"));
  } finally {
    deleteIfCurrent(activeNazurinRequests, normalizedRequestId, controller);
  }
}

async function performNazurinRequest({ artworkUrl, sourceUrl, testOnly, signal }) {
  const stored = await chrome.storage.local.get([
    settings.NAZURIN_API_HOST_STORAGE_KEY,
    settings.NAZURIN_API_TOKEN_STORAGE_KEY,
    settings.NAZURIN_VERIFIED_STORAGE_KEY
  ]);
  const host = settings.normalizeNazurinApiHost(stored[settings.NAZURIN_API_HOST_STORAGE_KEY]);
  const token = settings.normalizeNazurinApiToken(stored[settings.NAZURIN_API_TOKEN_STORAGE_KEY]);
  const endpoint = settings.buildNazurinApiEndpoint(host, token);
  const permissionPattern = settings.getNazurinPermissionPattern(host);
  if (!endpoint || !permissionPattern) return nazurinFailure("not-configured");

  const permitted = await chrome.permissions.contains({ origins: [permissionPattern] });
  if (!permitted) return nazurinFailure("permission-missing");

  if (!testOnly && stored[settings.NAZURIN_VERIFIED_STORAGE_KEY] !== true) {
    return nazurinFailure("not-verified");
  }

  if (signal.aborted || (sourceUrl && !await siteAccess.isEnabled(sourceUrl))) return nazurinFailure("permission-missing");
  const timeoutController = new AbortController();
  const abortForParent = () => timeoutController.abort("cancelled");
  signal.addEventListener("abort", abortForParent, { once: true });
  const timeout = setTimeout(() => timeoutController.abort("timeout"), settings.NAZURIN_REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json"
      },
      body: JSON.stringify(testOnly ? {} : {
        url: artworkUrl
      }),
      signal: timeoutController.signal
    });

    if (testOnly && (response.status === 400 || response.status === 422)) {
      return { ok: true, status: "reachable" };
    }
    if (!response.ok) return nazurinFailure("http-error", `HTTP ${response.status}`);
    if (testOnly) return nazurinFailure("invalid-response");

    let payload;
    try {
      payload = await response.json();
    } catch {
      return nazurinFailure("invalid-response");
    }
    if (!payload || typeof payload !== "object" || typeof payload.error !== "number") {
      return nazurinFailure("invalid-response");
    }
    if (payload.error !== 0) {
      return nazurinFailure("api-error", sanitizeApiMessage(payload.message || payload.detail));
    }
    return { ok: true, status: "accepted" };
  } catch {
    if (timeoutController.signal.aborted && timeoutController.signal.reason === "timeout") {
      return nazurinFailure("timeout");
    }
    return nazurinFailure("network-error");
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abortForParent);
  }
}

async function checkNazurinReady() {
  const stored = await chrome.storage.local.get([
    settings.NAZURIN_API_HOST_STORAGE_KEY,
    settings.NAZURIN_API_TOKEN_STORAGE_KEY,
    settings.NAZURIN_VERIFIED_STORAGE_KEY
  ]);
  const host = settings.normalizeNazurinApiHost(stored[settings.NAZURIN_API_HOST_STORAGE_KEY]);
  const token = settings.normalizeNazurinApiToken(stored[settings.NAZURIN_API_TOKEN_STORAGE_KEY]);
  const endpoint = settings.buildNazurinApiEndpoint(host, token);
  const permissionPattern = settings.getNazurinPermissionPattern(host);
  if (!endpoint || !permissionPattern) return nazurinFailure("not-configured");
  const permitted = await chrome.permissions.contains({ origins: [permissionPattern] });
  if (!permitted) return nazurinFailure("permission-missing");
  if (stored[settings.NAZURIN_VERIFIED_STORAGE_KEY] !== true) return nazurinFailure("not-verified");
  return { ok: true };
}

async function handleNazurinRetry(ids) {
  const readiness = await checkNazurinReady();
  if (!readiness.ok) return readiness;
  const targetIds = Array.isArray(ids)
    ? ids.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 80).slice(0, 100)
    : null;
  return nazurinQueue.retry(targetIds);
}

async function handleNazurinEnqueue(message, sender) {
  const readiness = await checkNazurinReady();
  if (!readiness.ok) return readiness;
  const rawItems = Array.isArray(message.items) ? message.items.slice(0, 50) : [];
  const senderSite = sites.siteForUrl(sender.url);
  const expectedTargetSite = senderSite === "pixivision" ? "pixiv" : senderSite;
  if (!expectedTargetSite) return nazurinFailure("unsupported-url");
  const validItems = [];
  for (const item of rawItems) {
    const rawUrl = typeof item === "string" ? item : item?.url;
    const canonical = sites.targetUrl(rawUrl);
    if (canonical && sites.siteForUrl(canonical) === expectedTargetSite) {
      validItems.push({
        url: canonical,
        title: typeof item === "object" && typeof item?.title === "string" ? item.title : "",
        artist: typeof item === "object" && typeof item?.artist === "string" ? item.artist : ""
      });
    }
  }
  if (validItems.length === 0) return nazurinFailure("unsupported-url");
  let origin = null;
  try { origin = new URL(sender.url).origin; } catch { origin = null; }
  return nazurinQueue.enqueue(validItems, { sourceOrigin: origin });
}

async function getNazurinStatus() {
  const stored = await chrome.storage.local.get([
    settings.NAZURIN_API_HOST_STORAGE_KEY,
    settings.NAZURIN_API_TOKEN_STORAGE_KEY,
    settings.NAZURIN_VERIFIED_STORAGE_KEY
  ]);
  const host = settings.normalizeNazurinApiHost(stored[settings.NAZURIN_API_HOST_STORAGE_KEY]);
  const token = settings.normalizeNazurinApiToken(stored[settings.NAZURIN_API_TOKEN_STORAGE_KEY]);
  const permissionPattern = settings.getNazurinPermissionPattern(host);
  const configured = Boolean(host && token && permissionPattern);
  const permitted = configured && await chrome.permissions.contains({ origins: [permissionPattern] });
  return {
    configured,
    verified: Boolean(configured && permitted && stored[settings.NAZURIN_VERIFIED_STORAGE_KEY] === true)
  };
}

function nazurinFailure(status, message) {
  return { ok: false, status, ...(message ? { message } : {}) };
}

function sanitizeApiMessage(value) {
  if (typeof value !== "string") return undefined;
  const normalized = value.replace(/[\r\n\t]+/g, " ").trim().slice(0, 160);
  return normalized || undefined;
}

function abortSiteRequests(origin) {
  for (const registry of [activePageRequests, activeUgoiraRequests, activeNazurinRequests]) {
    for (const controller of registry.values()) {
      try { if (new URL(controller.sourceUrl).origin === origin) controller.abort(); } catch { /* Test-only request. */ }
    }
  }
  void nazurinQueue.cancelByOrigin(origin);
}

function cancelRequest(registry, requestId) {
  const normalizedRequestId = normalizeRequestId(requestId);
  registry.get(normalizedRequestId)?.abort();
  registry.delete(normalizedRequestId);
}

function deleteIfCurrent(registry, requestId, controller) {
  if (registry.get(requestId) === controller) registry.delete(requestId);
}

async function fetchPages(illustId, signal) {
  const endpoint = `https://www.pixiv.net/ajax/illust/${illustId}/pages?lang=zh`;
  const response = await fetch(endpoint, {
    method: "GET",
    credentials: "include",
    headers: { Accept: "application/json" },
    signal
  });

  if (!response.ok) throw new Error(`Pixiv metadata request failed with ${response.status}`);
  return response.json();
}

async function fetchUgoiraMeta(illustId, signal) {
  const endpoint = `https://www.pixiv.net/ajax/illust/${illustId}/ugoira_meta?lang=zh`;
  const response = await fetch(endpoint, {
    method: "GET",
    credentials: "include",
    headers: { Accept: "application/json" },
    signal
  });

  if (!response.ok) throw new Error(`Pixiv ugoira metadata request failed with ${response.status}`);
  return response.json();
}

function isTrustedPixivSender(sender) {
  try {
    const url = new URL(sender.url || "");
    return sender.id === chrome.runtime.id && url.protocol === "https:" && url.hostname === "www.pixiv.net";
  } catch {
    return false;
  }
}

function isTrustedExtensionSender(sender) {
  try {
    const url = new URL(sender.url || "");
    return sender.id === chrome.runtime.id && url.protocol === "chrome-extension:" &&
      url.hostname === chrome.runtime.id;
  } catch {
    return false;
  }
}

function isTrustedPixivisionSender(sender) {
  return sender.id === chrome.runtime.id && sites.siteForUrl(sender.url) === "pixivision";
}

function isTrustedTwitterSender(sender) {
  try {
    const url = new URL(sender.url || "");
    return sender.id === chrome.runtime.id && url.protocol === "https:" &&
      sites.siteForUrl(url.href) === "twitter";
  } catch {
    return false;
  }
}

function normalizeTweetUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port ||
        sites.siteForUrl(url.href) !== "twitter") return null;
    return sites.targetUrl(value);
  } catch {
    return null;
  }
}

function normalizeIllustId(value) {
  return typeof value === "string" && /^\d+$/.test(value) ? value : null;
}

function normalizeRequestId(value) {
  return typeof value === "string" && /^[a-z0-9-]{1,80}$/i.test(value) ? value : null;
}
