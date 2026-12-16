(() => {
  "use strict";

  const settings = globalThis.PixivPreviewSettings;
  const i18n = globalThis.P2I18n;
  const t = i18n.t;
  const sync = globalThis.chrome?.storage?.sync;
  const local = globalThis.chrome?.storage?.local;
  const byId = (id) => document.getElementById(id);
  const delayRange = byId("delay-range");
  const delayNumber = byId("delay-number");
  const residueRange = byId("residue-range");
  const residueNumber = byId("residue-number");
  const maxWidthRange = byId("max-width-range");
  const maxWidthNumber = byId("max-width-number");
  const occluded = byId("occluded-switch");
  const original = byId("original-upgrade");
  const autoArrange = byId("auto-arrange");
  const stickyShortcut = byId("sticky-shortcut");
  const nazurinShortcut = byId("nazurin-shortcut");
  const nazurinAutoHide = byId("nazurin-auto-hide");
  const nazurinSubmittedBadge = byId("nazurin-submitted-badge");
  const nazurinItemGap = byId("nazurin-item-gap");
  const nazurinBatchSize = byId("nazurin-batch-size");
  const nazurinBatchPause = byId("nazurin-batch-pause");
  const historyCount = byId("nazurin-history-count");
  const historyEmpty = byId("nazurin-history-empty");
  const historyList = byId("nazurin-history-list");
  const historyStatus = byId("nazurin-history-status");
  const retryAllButton = byId("nazurin-retry-all");
  const clearHistoryButton = byId("nazurin-clear-history");
  const copyShortcut = byId("copy-shortcut");
  const reset = byId("reset-button");
  const saveStatus = byId("save-status");
  const sectionStatuses = {
    preview: byId("status-preview"),
    shortcuts: byId("status-shortcuts"),
    nazurin: byId("status-nazurin")
  };
  const sectionStatusTimers = new Map();
  const hostInput = byId("nazurin-host");
  const tokenInput = byId("nazurin-token");
  const httpWarning = byId("nazurin-http-warning");
  const nazurinSave = byId("nazurin-save");
  const nazurinTest = byId("nazurin-test");
  const nazurinClear = byId("nazurin-clear");
  const nazurinStatus = byId("nazurin-status");
  const verificationIndicator = byId("nazurin-verification-indicator");
  let savedHost = "";
  let statusTimer = 0;
  let nazurinStatusTimer = 0;
  let historyStatusTimer = 0;
  let saveTimer = 0;
  let residueTimer = 0;
  let maxWidthTimer = 0;
  let stickyCode = settings.DEFAULT_STICKY_SHORTCUT_CODE;
  let nazurinCode = settings.DEFAULT_NAZURIN_SHORTCUT_CODE;
  let copyCode = settings.DEFAULT_COPY_SHORTCUT_CODE;

  i18n.localizeDocument();
  nazurinItemGap?.setAttribute?.("aria-label", t("nazurinItemGapLabel"));
  nazurinBatchSize?.setAttribute?.("aria-label", t("nazurinBatchSizeLabel"));
  nazurinBatchPause?.setAttribute?.("aria-label", t("nazurinBatchPauseLabel"));
  document.title = t("settingsTitle");
  const version = globalThis.chrome?.runtime?.getManifest?.().version;
  byId("extension-version").textContent = version ? `· v${version}` : "";
  byId("open-options")?.addEventListener("click", () => globalThis.chrome.runtime.openOptionsPage());

  byId("start-setup")?.addEventListener("click", async () => {
    try {
      await local.set({ p2SetupRestartRequested: true });
      await globalThis.chrome.runtime.openOptionsPage();
    } catch { showStatus("saveFailed"); }
  });

  for (const input of [delayRange, delayNumber]) {
    input.min = String(settings.MIN_HOVER_DELAY_MS);
    input.max = String(settings.MAX_HOVER_DELAY_MS);
    input.step = String(settings.HOVER_DELAY_STEP_MS);
  }
  for (const input of [residueRange, residueNumber]) {
    input.min = String(settings.MIN_HOVER_RESIDUE_MS);
    input.max = String(settings.MAX_HOVER_RESIDUE_MS);
    input.step = String(settings.HOVER_RESIDUE_STEP_MS);
  }
  for (const input of [maxWidthRange, maxWidthNumber]) {
    input.min = String(settings.MIN_PREVIEW_WIDTH_PX);
    input.max = String(settings.MAX_PREVIEW_WIDTH_PX);
    input.step = String(settings.PREVIEW_WIDTH_STEP_PX);
  }
  if (nazurinItemGap) {
    nazurinItemGap.min = String(settings.MIN_NAZURIN_GAP_MS);
    nazurinItemGap.max = String(settings.MAX_NAZURIN_ITEM_GAP_MS);
    nazurinItemGap.step = "50";
  }
  if (nazurinBatchSize) {
    nazurinBatchSize.min = String(settings.MIN_NAZURIN_BATCH_SIZE);
    nazurinBatchSize.max = String(settings.MAX_NAZURIN_BATCH_SIZE);
    nazurinBatchSize.step = "1";
  }
  if (nazurinBatchPause) {
    nazurinBatchPause.min = String(settings.MIN_NAZURIN_GAP_MS);
    nazurinBatchPause.max = String(settings.MAX_NAZURIN_BATCH_PAUSE_MS);
    nazurinBatchPause.step = "100";
  }

  const ERROR_STATUS_KEYS = new Set(["saveFailed", "cannotSave", "readFailed", "shortcutConflict"]);

  function showStatus(key, section = null) {
    const target = (section && sectionStatuses[section]) || saveStatus;
    if (!target) return;
    const tone = ERROR_STATUS_KEYS.has(key) ? "error" : "success";
    if (target === saveStatus) {
      clearTimeout(statusTimer);
      saveStatus.textContent = t(key);
      saveStatus.dataset.tone = tone;
      statusTimer = window.setTimeout(() => {
        saveStatus.textContent = "";
        delete saveStatus.dataset.tone;
      }, 1800);
      return;
    }
    clearTimeout(sectionStatusTimers.get(target));
    target.textContent = t(key);
    target.dataset.tone = tone;
    target.dataset.visible = "true";
    sectionStatusTimers.set(target, window.setTimeout(() => {
      delete target.dataset.visible;
      sectionStatusTimers.set(target, window.setTimeout(() => {
        if (!target.dataset.visible) {
          target.textContent = "";
          delete target.dataset.tone;
        }
      }, 220));
    }, 1800));
  }

  function showNazurin(message, tone = "success", persistent = false) {
    clearTimeout(nazurinStatusTimer);
    nazurinStatus.textContent = message;
    nazurinStatus.dataset.tone = tone;
    if (!persistent) nazurinStatusTimer = window.setTimeout(() => {
      nazurinStatus.textContent = "";
      delete nazurinStatus.dataset.tone;
    }, 3200);
  }

  function syncBatchPauseState() {
    if (!nazurinBatchPause) return;
    const row = typeof nazurinBatchPause.closest === "function"
      ? nazurinBatchPause.closest("[data-nazurin-dependent]")
      : null;
    const locked = row?.dataset?.locked === "true";
    const batchZero = settings.normalizeNazurinBatchSize(nazurinBatchSize?.value) === 0;
    nazurinBatchPause.disabled = locked || batchZero;
  }

  function updateNazurinDependencies(host, token) {
    const configured = Boolean(settings.buildNazurinApiEndpoint(host, token));
    for (const row of document.querySelectorAll("[data-nazurin-dependent]")) {
      row.dataset.locked = String(!configured);
      const controls = typeof row.querySelectorAll === "function"
        ? row.querySelectorAll("input, .shortcut-key")
        : [row.querySelector("input, .shortcut-key")].filter(Boolean);
      for (const control of controls) control.disabled = !configured;
      row.tabIndex = configured ? -1 : 0;
    }
    if (typeof syncBatchPauseState === "function") syncBatchPauseState();
    if (!configured) {
      nazurinShortcut.classList.remove("pfp-is-capturing");
      updateShortcutUi();
    }
  }
  for (const tip of document.querySelectorAll(".nazurin-config-tip")) {
    tip.addEventListener("click", () => {
      const section = document.querySelector(".nazurin-settings");
      section.open = true;
      section.scrollIntoView({ block: "nearest", behavior: "smooth" });
      hostInput.focus();
    });
  }
  updateNazurinDependencies("", "");
  globalThis.chrome?.storage?.onChanged?.addListener(async (changes, area) => {
    if (area !== "local" || !local) return;
    try {
      const stored = await local.get([
        settings.NAZURIN_API_HOST_STORAGE_KEY,
        settings.NAZURIN_API_TOKEN_STORAGE_KEY,
        settings.NAZURIN_HISTORY_STORAGE_KEY
      ]);
      updateNazurinDependencies(stored[settings.NAZURIN_API_HOST_STORAGE_KEY], stored[settings.NAZURIN_API_TOKEN_STORAGE_KEY]);
      if (changes?.[settings.NAZURIN_HISTORY_STORAGE_KEY]) {
        renderNazurinHistory(changes[settings.NAZURIN_HISTORY_STORAGE_KEY].newValue);
      } else {
        renderNazurinHistory(stored[settings.NAZURIN_HISTORY_STORAGE_KEY]);
      }
    } catch { updateNazurinDependencies("", ""); }
  });

  function setVerified(value) {
    verificationIndicator.dataset.verified = String(value === true);
  }

  function setNazurinBusy(value) {
    for (const button of [nazurinSave, nazurinTest, nazurinClear]) button.disabled = value;
  }

  function displayDelay(value) {
    const normalized = settings.normalizeHoverDelay(value);
    delayRange.value = delayNumber.value = String(normalized);
    return normalized;
  }

  function displayResidue(value) {
    const normalized = settings.normalizeHoverResidue(value);
    residueRange.value = residueNumber.value = String(normalized);
    return normalized;
  }

  function displayMaxWidth(value) {
    const normalized = settings.normalizeMaxPreviewWidth(value);
    maxWidthRange.value = maxWidthNumber.value = String(normalized);
    return normalized;
  }

  function displayNazurinPacing(itemGap, batchSize, batchPause) {
    const gap = settings.normalizeNazurinItemGapMs(itemGap);
    const batch = settings.normalizeNazurinBatchSize(batchSize);
    const pause = settings.normalizeNazurinBatchPauseMs(batchPause);
    if (nazurinItemGap) nazurinItemGap.value = String(gap);
    if (nazurinBatchSize) nazurinBatchSize.value = String(batch);
    if (nazurinBatchPause) nazurinBatchPause.value = String(pause);
    syncBatchPauseState();
    return { itemGapMs: gap, batchSize: batch, batchPauseMs: pause };
  }

  async function saveSync(values, section = null) {
    if (!sync) return showStatus("cannotSave", section);
    try { await sync.set(values); showStatus("saved", section); }
    catch { showStatus("saveFailed", section); }
  }

  function updateShortcutUi() {
    stickyShortcut.textContent = settings.shortcutCodeLabel(stickyCode);
    nazurinShortcut.textContent = settings.shortcutCodeLabel(nazurinCode);
    copyShortcut.textContent = settings.shortcutCodeLabel(copyCode);
  }

  function bindShortcut(button, type) {
    button.addEventListener("click", () => {
      document.querySelectorAll(".shortcut-key").forEach((element) => element.classList.remove("pfp-is-capturing"));
      button.classList.add("pfp-is-capturing");
      button.textContent = t("pressShortcut");
      button.focus();
    });
    button.addEventListener("keydown", async (event) => {
      if (button.disabled || !button.classList.contains("pfp-is-capturing")) return;
      event.preventDefault();
      event.stopPropagation();
      const code = settings.normalizeShortcutCode(event.code, "");
      if (!code) return;
      const codes = { sticky: stickyCode, nazurin: nazurinCode, copy: copyCode };
      if (Object.entries(codes).some(([name, value]) => name !== type && value === code)) {
        showStatus("shortcutConflict", "shortcuts");
        updateShortcutUi();
        button.classList.remove("pfp-is-capturing");
        return;
      }
      if (type === "sticky") stickyCode = code;
      else if (type === "nazurin") nazurinCode = code;
      else copyCode = code;
      button.classList.remove("pfp-is-capturing");
      updateShortcutUi();
      await saveSync({ [type === "sticky" ? settings.STICKY_SHORTCUT_STORAGE_KEY : type === "nazurin" ? settings.NAZURIN_SHORTCUT_STORAGE_KEY : settings.COPY_SHORTCUT_STORAGE_KEY]: code }, "shortcuts");
    });
    button.addEventListener("blur", () => {
      button.classList.remove("pfp-is-capturing");
      updateShortcutUi();
    });
  }
  bindShortcut(stickyShortcut, "sticky");
  bindShortcut(nazurinShortcut, "nazurin");
  bindShortcut(copyShortcut, "copy");

  async function saveDelay(value) { await saveSync({ [settings.STORAGE_KEY]: displayDelay(value) }, "preview"); }
  async function saveResidue(value) { await saveSync({ [settings.RESIDUE_STORAGE_KEY]: displayResidue(value) }, "preview"); }
  async function saveMaxWidth(value) { await saveSync({ [settings.MAX_PREVIEW_WIDTH_STORAGE_KEY]: displayMaxWidth(value) }, "preview"); }
  delayRange.addEventListener("input", () => {
    delayNumber.value = delayRange.value;
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => saveDelay(delayRange.value), 150);
  });
  delayRange.addEventListener("change", () => saveDelay(delayRange.value));
  delayNumber.addEventListener("change", () => saveDelay(delayNumber.value));
  delayNumber.addEventListener("keydown", (event) => { if (event.key === "Enter") delayNumber.blur(); });
  residueRange.addEventListener("input", () => {
    residueNumber.value = residueRange.value;
    clearTimeout(residueTimer);
    residueTimer = window.setTimeout(() => saveResidue(residueRange.value), 150);
  });
  residueRange.addEventListener("change", () => saveResidue(residueRange.value));
  residueNumber.addEventListener("change", () => saveResidue(residueNumber.value));
  residueNumber.addEventListener("keydown", (event) => { if (event.key === "Enter") residueNumber.blur(); });
  maxWidthRange.addEventListener("input", () => {
    maxWidthNumber.value = maxWidthRange.value;
    clearTimeout(maxWidthTimer);
    maxWidthTimer = window.setTimeout(() => saveMaxWidth(maxWidthRange.value), 150);
  });
  maxWidthRange.addEventListener("change", () => saveMaxWidth(maxWidthRange.value));
  maxWidthNumber.addEventListener("change", () => saveMaxWidth(maxWidthNumber.value));
  maxWidthNumber.addEventListener("keydown", (event) => { if (event.key === "Enter") maxWidthNumber.blur(); });
  occluded.addEventListener("change", () => saveSync({ [settings.OCCLUDED_SWITCH_STORAGE_KEY]: settings.normalizeOccludedSwitch(occluded.checked) }, "preview"));
  original.addEventListener("change", () => saveSync({ [settings.ORIGINAL_UPGRADE_STORAGE_KEY]: settings.normalizeOriginalUpgrade(original.checked) }, "preview"));
  autoArrange.addEventListener("change", () => saveSync({
    [settings.AUTO_ARRANGE_STORAGE_KEY]: settings.normalizeAutoArrange(autoArrange.checked)
  }, "preview"));

  nazurinAutoHide.addEventListener("change", () => {
    if (!nazurinAutoHide.disabled) saveSync({ [settings.NAZURIN_AUTO_HIDE_STORAGE_KEY]: nazurinAutoHide.checked }, "nazurin");
  });
  nazurinSubmittedBadge.addEventListener("change", () => {
    if (!nazurinSubmittedBadge.disabled) {
      saveSync({ [settings.NAZURIN_BADGE_STORAGE_KEY]: settings.normalizeNazurinBadge(nazurinSubmittedBadge.checked) }, "nazurin");
    }
  });
  nazurinItemGap?.addEventListener("change", () => {
    if (nazurinItemGap.disabled) return;
    const normalized = settings.normalizeNazurinItemGapMs(nazurinItemGap.value);
    nazurinItemGap.value = String(normalized);
    saveSync({ [settings.NAZURIN_ITEM_GAP_MS_STORAGE_KEY]: normalized }, "nazurin");
  });
  nazurinItemGap?.addEventListener("keydown", (event) => { if (event.key === "Enter") nazurinItemGap.blur(); });
  nazurinBatchSize?.addEventListener("input", () => {
    syncBatchPauseState();
  });
  nazurinBatchSize?.addEventListener("change", () => {
    if (nazurinBatchSize.disabled) return;
    const normalized = settings.normalizeNazurinBatchSize(nazurinBatchSize.value);
    nazurinBatchSize.value = String(normalized);
    syncBatchPauseState();
    saveSync({ [settings.NAZURIN_BATCH_SIZE_STORAGE_KEY]: normalized }, "nazurin");
  });
  nazurinBatchSize?.addEventListener("keydown", (event) => { if (event.key === "Enter") nazurinBatchSize.blur(); });
  nazurinBatchPause?.addEventListener("change", () => {
    if (nazurinBatchPause.disabled) return;
    const normalized = settings.normalizeNazurinBatchPauseMs(nazurinBatchPause.value);
    nazurinBatchPause.value = String(normalized);
    saveSync({ [settings.NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY]: normalized }, "nazurin");
  });
  nazurinBatchPause?.addEventListener("keydown", (event) => { if (event.key === "Enter") nazurinBatchPause.blur(); });

  const SITE_LABELS = Object.freeze({
    pixiv: "Pixiv",
    danbooru: "Danbooru",
    yandere: "yande.re",
    konachan: "Konachan",
    zerochan: "Zerochan",
    twitter: "X"
  });

  function showHistoryStatus(message, tone = "success") {
    clearTimeout(historyStatusTimer);
    historyStatus.textContent = message;
    historyStatus.dataset.tone = tone;
    historyStatusTimer = window.setTimeout(() => {
      historyStatus.textContent = "";
      delete historyStatus.dataset.tone;
    }, 3200);
  }

  function formatHistoryLabel(entry) {
    try {
      const url = new URL(entry.url);
      if (entry.site === "twitter") {
        const match = url.pathname.match(/^\/([^/]+)\/status\/(\d+)/);
        return match ? `@${match[1]} / ${match[2]}` : entry.url;
      }
      const idMatch = url.pathname.match(/(\d+)(?:\/)?$/);
      return idMatch ? `#${idMatch[1]}` : entry.url;
    } catch {
      return entry.url || "";
    }
  }

  function formatHistoryTime(timestamp) {
    const numeric = Number(timestamp);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    const date = new Date(numeric);
    if (Number.isNaN(date.getTime())) return null;
    const now = new Date();
    const pad = (value) => String(value).padStart(2, "0");
    const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const full = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hm}:${pad(date.getSeconds())}`;
    const sameDay = date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();
    if (sameDay) return { short: hm, full };
    const md = `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hm}`;
    if (date.getFullYear() === now.getFullYear()) return { short: md, full };
    return { short: `${date.getFullYear()}-${md}`, full };
  }

  function historyErrorText(entry) {
    if (entry.errorStatus === "interrupted") return t("nazurinInterrupted");
    if (entry.errorStatus === "unsupported-url") return t("nazurinUnsupportedUrl");
    return nazurinResult({ ok: false, status: entry.errorStatus, message: entry.errorMessage });
  }

  function historyStatusText(entry) {
    const keys = {
      queued: "nazurinStatusQueued",
      sending: "nazurinStatusSending",
      accepted: "nazurinStatusAccepted",
      failed: "nazurinStatusFailed"
    };
    return t(keys[entry.status] || "nazurinStatusFailed");
  }

  function renderNazurinHistory(items) {
    const list = Array.isArray(items) ? items : [];
    const failedCount = list.filter((entry) => entry?.status === "failed").length;
    const clearableCount = list.filter((entry) => entry?.status === "accepted" || entry?.status === "failed").length;
    historyCount.hidden = list.length === 0;
    historyCount.textContent = list.length ? String(list.length) : "";
    retryAllButton.hidden = failedCount === 0;
    clearHistoryButton.hidden = clearableCount === 0;
    historyEmpty.hidden = list.length > 0;
    if (typeof document.createElement !== "function") return;
    historyList.textContent = "";
    for (const entry of list) {
      if (!entry || typeof entry.url !== "string") continue;
      const item = document.createElement("li");
      item.className = "history-item";
      item.dataset.status = entry.status || "failed";

      const dot = document.createElement("span");
      dot.className = "history-status-dot";
      dot.title = historyStatusText(entry);
      dot.setAttribute("aria-label", dot.title);

      const info = document.createElement("div");
      info.className = "history-info";

      const header = document.createElement("div");
      header.className = "history-meta";
      const siteBadge = document.createElement("span");
      siteBadge.className = "history-site";
      siteBadge.textContent = SITE_LABELS[entry.site] || entry.site || "";

      const idLabel = formatHistoryLabel(entry);
      const title = typeof entry.title === "string" ? entry.title.trim() : "";
      const artist = typeof entry.artist === "string" ? entry.artist.trim() : "";
      const primaryLabel = title && artist ? `${title} - ${artist}` : (title || idLabel);

      const link = document.createElement("a");
      link.className = "history-link";
      link.href = entry.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = primaryLabel;
      link.title = title ? `${primaryLabel} (${idLabel})` : entry.url;
      header.append(siteBadge, link);
      info.append(header);

      const subParts = [];
      if (!title && artist) subParts.push(artist);
      if (title && idLabel) subParts.push(idLabel);
      const timeInfo = formatHistoryTime(entry.updatedAt || entry.createdAt);
      if (subParts.length > 0 || timeInfo) {
        const submeta = document.createElement("div");
        submeta.className = "history-submeta";
        if (subParts.length > 0) {
          const detail = document.createElement("span");
          detail.className = "history-subtext";
          detail.textContent = subParts.join(" · ");
          submeta.append(detail);
        }
        if (timeInfo) {
          const timeEl = document.createElement("time");
          timeEl.className = "history-time";
          timeEl.textContent = timeInfo.short;
          timeEl.title = timeInfo.full;
          submeta.append(timeEl);
        }
        info.append(submeta);
      }

      if (entry.status === "failed") {
        const errorLine = document.createElement("p");
        errorLine.className = "history-error";
        errorLine.textContent = historyErrorText(entry);
        info.append(errorLine);
      }

      item.append(dot, info);
      if (entry.status === "failed") {
        const retryBtn = document.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "history-retry-button";
        retryBtn.textContent = t("retry");
        retryBtn.addEventListener("click", () => { void retryHistoryItems([entry.id]); });
        item.append(retryBtn);
      }
      historyList.append(item);
    }
  }

  async function retryHistoryItems(ids = null) {
    try {
      const response = await globalThis.chrome.runtime.sendMessage({ type: "p2-nazurin-retry", ids });
      if (response?.ok) {
        showHistoryStatus(t("nazurinRetryQueued"));
      } else {
        showHistoryStatus(nazurinResult(response), "error");
      }
    } catch {
      showHistoryStatus(t("backgroundUnavailable"), "error");
    }
  }

  retryAllButton.addEventListener("click", () => { void retryHistoryItems(null); });
  clearHistoryButton.addEventListener("click", async () => {
    try {
      const response = await globalThis.chrome.runtime.sendMessage({ type: "p2-nazurin-clear-history" });
      if (response?.ok) {
        showHistoryStatus(t("nazurinHistoryCleared"));
      } else {
        showHistoryStatus(t("operationFailed"), "error");
      }
    } catch {
      showHistoryStatus(t("backgroundUnavailable"), "error");
    }
  });

  function updateHttpWarning() {
    httpWarning.hidden = !settings.isInsecureRemoteNazurinHost(hostInput.value);
  }
  hostInput.addEventListener("input", updateHttpWarning);

  function validateNazurin() {
    const host = settings.normalizeNazurinApiHost(hostInput.value);
    const token = settings.normalizeNazurinApiToken(tokenInput.value);
    if (!host) { showNazurin(t("invalidHost"), "error", true); hostInput.focus(); return null; }
    if (!token) { showNazurin(t("invalidToken"), "error", true); tokenInput.focus(); return null; }
    return { host, token, permissionPattern: settings.getNazurinPermissionPattern(host) };
  }

  function nazurinResult(response) {
    if (response?.ok) return t("connectionSuccess");
    const key = {
      "not-configured": "notConfigured", "not-verified": "notVerified", "permission-missing": "permissionMissing",
      timeout: "timeout", "network-error": "networkError", "http-error": "httpError",
      "api-error": "apiError", "invalid-response": "invalidResponse"
    }[response?.status];
    return response?.message || t(key || "operationFailed");
  }

  async function releaseServerPermission(pattern) {
    const stored = await local.get("p2EnabledSiteOrigins");
    if (pattern !== "https://www.pixiv.net/*" && !stored.p2EnabledSiteOrigins?.some((origin) => `${origin}/*` === pattern)) {
      await globalThis.chrome.permissions.remove({ origins: [pattern] });
    }
  }

  nazurinSave.addEventListener("click", async () => {
    const config = validateNazurin();
    if (!config || !local || !globalThis.chrome?.permissions) return;
    const oldPattern = settings.getNazurinPermissionPattern(savedHost);
    setNazurinBusy(true);
    let saved = false;
    try {
      if (!await globalThis.chrome.permissions.request({ origins: [config.permissionPattern] })) {
        showNazurin(t("permissionDenied"), "error", true);
        return;
      }
      await local.set({
        [settings.NAZURIN_API_HOST_STORAGE_KEY]: config.host,
        [settings.NAZURIN_API_TOKEN_STORAGE_KEY]: config.token,
        [settings.NAZURIN_VERIFIED_STORAGE_KEY]: false
      });
      saved = true;
      savedHost = config.host;
      updateNazurinDependencies(config.host, config.token);
      hostInput.value = config.host;
      setVerified(false);
      if (oldPattern && oldPattern !== config.permissionPattern) {
        try { await releaseServerPermission(oldPattern); }
        catch { showNazurin(t("configSavedOldPermissionFailed"), "warning", true); return; }
      }
      updateHttpWarning();
      showNazurin(t("configSavedNeedsTest"), "warning", true);
    } catch {
      if (!saved && oldPattern !== config.permissionPattern) {
        try { await releaseServerPermission(config.permissionPattern); } catch { /* best effort */ }
      }
      showNazurin(t("configSaveFailed"), "error", true);
    } finally { setNazurinBusy(false); }
  });

  nazurinTest.addEventListener("click", async () => {
    const current = validateNazurin();
    if (!current || !local) return;
    if (current.host !== savedHost) return showNazurin(t("hostChanged"), "warning", true);
    const saved = await local.get([settings.NAZURIN_API_TOKEN_STORAGE_KEY]).catch(() => ({}));
    if (current.token !== saved[settings.NAZURIN_API_TOKEN_STORAGE_KEY]) return showNazurin(t("tokenChanged"), "warning", true);
    setNazurinBusy(true);
    showNazurin(t("testing"), "warning", true);
    try {
      const response = await globalThis.chrome.runtime.sendMessage({ type: "pfp-nazurin-test", requestId: `test-${Date.now().toString(36)}` });
      if (response?.ok) {
        await local.set({ [settings.NAZURIN_VERIFIED_STORAGE_KEY]: true });
        setVerified(true);
      } else {
        await local.set({ [settings.NAZURIN_VERIFIED_STORAGE_KEY]: false });
        setVerified(false);
      }
      showNazurin(nazurinResult(response), response?.ok ? "success" : "error", !response?.ok);
    } catch {
      setVerified(false);
      showNazurin(t("backgroundUnavailable"), "error", true);
    } finally { setNazurinBusy(false); }
  });

  nazurinClear.addEventListener("click", async () => {
    if (!local) return;
    setNazurinBusy(true);
    const pattern = settings.getNazurinPermissionPattern(savedHost);
    try {
      await local.remove([settings.NAZURIN_API_HOST_STORAGE_KEY, settings.NAZURIN_API_TOKEN_STORAGE_KEY, settings.NAZURIN_VERIFIED_STORAGE_KEY]);
      updateNazurinDependencies("", "");
      if (pattern) await releaseServerPermission(pattern);
      savedHost = "";
      hostInput.value = tokenInput.value = "";
      setVerified(false);
      updateHttpWarning();
      showNazurin(t("configCleared"));
    } catch { showNazurin(t("clearFailed"), "error", true); }
    finally { setNazurinBusy(false); }
  });

  reset.addEventListener("click", async () => {
    clearTimeout(saveTimer); clearTimeout(residueTimer); clearTimeout(maxWidthTimer);
    stickyCode = settings.DEFAULT_STICKY_SHORTCUT_CODE;
    nazurinCode = settings.DEFAULT_NAZURIN_SHORTCUT_CODE;
    copyCode = settings.DEFAULT_COPY_SHORTCUT_CODE;
    displayDelay(settings.DEFAULT_HOVER_DELAY_MS);
    displayResidue(settings.DEFAULT_HOVER_RESIDUE_MS);
    displayMaxWidth(settings.DEFAULT_MAX_PREVIEW_WIDTH_PX);
    occluded.checked = settings.DEFAULT_OCCLUDED_SWITCH_ENABLED;
    original.checked = settings.DEFAULT_ORIGINAL_UPGRADE_ENABLED;
    autoArrange.checked = settings.DEFAULT_AUTO_ARRANGE_ENABLED;
    nazurinAutoHide.checked = settings.DEFAULT_NAZURIN_AUTO_HIDE;
    nazurinSubmittedBadge.checked = settings.DEFAULT_NAZURIN_BADGE;
    displayNazurinPacing(
      settings.DEFAULT_NAZURIN_ITEM_GAP_MS,
      settings.DEFAULT_NAZURIN_BATCH_SIZE,
      settings.DEFAULT_NAZURIN_BATCH_PAUSE_MS
    );
    updateShortcutUi();
    if (!sync) return showStatus("cannotSave");
    try {
      await sync.set({
        [settings.STORAGE_KEY]: settings.DEFAULT_HOVER_DELAY_MS,
        [settings.RESIDUE_STORAGE_KEY]: settings.DEFAULT_HOVER_RESIDUE_MS,
        [settings.MAX_PREVIEW_WIDTH_STORAGE_KEY]: settings.DEFAULT_MAX_PREVIEW_WIDTH_PX,
        [settings.OCCLUDED_SWITCH_STORAGE_KEY]: settings.DEFAULT_OCCLUDED_SWITCH_ENABLED,
        [settings.ORIGINAL_UPGRADE_STORAGE_KEY]: settings.DEFAULT_ORIGINAL_UPGRADE_ENABLED,
        [settings.AUTO_ARRANGE_STORAGE_KEY]: settings.DEFAULT_AUTO_ARRANGE_ENABLED,
        [settings.STICKY_SHORTCUT_STORAGE_KEY]: stickyCode,
        [settings.NAZURIN_AUTO_HIDE_STORAGE_KEY]: settings.DEFAULT_NAZURIN_AUTO_HIDE,
        [settings.NAZURIN_BADGE_STORAGE_KEY]: settings.DEFAULT_NAZURIN_BADGE,
        [settings.NAZURIN_ITEM_GAP_MS_STORAGE_KEY]: settings.DEFAULT_NAZURIN_ITEM_GAP_MS,
        [settings.NAZURIN_BATCH_SIZE_STORAGE_KEY]: settings.DEFAULT_NAZURIN_BATCH_SIZE,
        [settings.NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY]: settings.DEFAULT_NAZURIN_BATCH_PAUSE_MS,
        [settings.COPY_SHORTCUT_STORAGE_KEY]: copyCode,
        [settings.NAZURIN_SHORTCUT_STORAGE_KEY]: nazurinCode
      });
      showStatus("restored");
    } catch { showStatus("saveFailed"); }
  });

  (async () => {
    try {
      const stored = sync ? await sync.get({
        [settings.STORAGE_KEY]: settings.DEFAULT_HOVER_DELAY_MS,
        [settings.RESIDUE_STORAGE_KEY]: settings.DEFAULT_HOVER_RESIDUE_MS,
        [settings.MAX_PREVIEW_WIDTH_STORAGE_KEY]: settings.DEFAULT_MAX_PREVIEW_WIDTH_PX,
        [settings.OCCLUDED_SWITCH_STORAGE_KEY]: settings.DEFAULT_OCCLUDED_SWITCH_ENABLED,
        [settings.ORIGINAL_UPGRADE_STORAGE_KEY]: settings.DEFAULT_ORIGINAL_UPGRADE_ENABLED,
        [settings.AUTO_ARRANGE_STORAGE_KEY]: settings.DEFAULT_AUTO_ARRANGE_ENABLED,
        [settings.STICKY_SHORTCUT_STORAGE_KEY]: settings.DEFAULT_STICKY_SHORTCUT_CODE,
        [settings.NAZURIN_AUTO_HIDE_STORAGE_KEY]: settings.DEFAULT_NAZURIN_AUTO_HIDE,
        [settings.NAZURIN_BADGE_STORAGE_KEY]: settings.DEFAULT_NAZURIN_BADGE,
        [settings.NAZURIN_ITEM_GAP_MS_STORAGE_KEY]: settings.DEFAULT_NAZURIN_ITEM_GAP_MS,
        [settings.NAZURIN_BATCH_SIZE_STORAGE_KEY]: settings.DEFAULT_NAZURIN_BATCH_SIZE,
        [settings.NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY]: settings.DEFAULT_NAZURIN_BATCH_PAUSE_MS,
        [settings.COPY_SHORTCUT_STORAGE_KEY]: settings.DEFAULT_COPY_SHORTCUT_CODE,
        [settings.NAZURIN_SHORTCUT_STORAGE_KEY]: settings.DEFAULT_NAZURIN_SHORTCUT_CODE
      }) : {};
      displayDelay(stored[settings.STORAGE_KEY]);
      displayResidue(stored[settings.RESIDUE_STORAGE_KEY]);
      displayMaxWidth(stored[settings.MAX_PREVIEW_WIDTH_STORAGE_KEY]);
      occluded.checked = settings.normalizeOccludedSwitch(stored[settings.OCCLUDED_SWITCH_STORAGE_KEY]);
      original.checked = settings.normalizeOriginalUpgrade(stored[settings.ORIGINAL_UPGRADE_STORAGE_KEY]);
      nazurinAutoHide.checked = stored[settings.NAZURIN_AUTO_HIDE_STORAGE_KEY] === true;
      nazurinSubmittedBadge.checked = settings.normalizeNazurinBadge(stored[settings.NAZURIN_BADGE_STORAGE_KEY]);
      displayNazurinPacing(
        stored[settings.NAZURIN_ITEM_GAP_MS_STORAGE_KEY],
        stored[settings.NAZURIN_BATCH_SIZE_STORAGE_KEY],
        stored[settings.NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY]
      );
      autoArrange.checked = settings.normalizeAutoArrange(stored[settings.AUTO_ARRANGE_STORAGE_KEY]);
      stickyCode = settings.normalizeShortcutCode(stored[settings.STICKY_SHORTCUT_STORAGE_KEY], settings.DEFAULT_STICKY_SHORTCUT_CODE);
      nazurinCode = settings.normalizeShortcutCode(stored[settings.NAZURIN_SHORTCUT_STORAGE_KEY], settings.DEFAULT_NAZURIN_SHORTCUT_CODE);
      copyCode = settings.normalizeShortcutCode(stored[settings.COPY_SHORTCUT_STORAGE_KEY], settings.DEFAULT_COPY_SHORTCUT_CODE);
      if (stickyCode === nazurinCode) nazurinCode = settings.DEFAULT_NAZURIN_SHORTCUT_CODE;
      updateShortcutUi();
    } catch { showStatus("readFailed"); }
  })();

  (async () => {
    if (!local) { setNazurinBusy(true); return showNazurin(t("localStorageUnavailable"), "error", true); }
    try {
      const stored = await local.get({
        [settings.NAZURIN_API_HOST_STORAGE_KEY]: "",
        [settings.NAZURIN_API_TOKEN_STORAGE_KEY]: "",
        [settings.NAZURIN_VERIFIED_STORAGE_KEY]: false,
        [settings.NAZURIN_HISTORY_STORAGE_KEY]: []
      });
      savedHost = settings.normalizeNazurinApiHost(stored[settings.NAZURIN_API_HOST_STORAGE_KEY]) || "";
      hostInput.value = savedHost;
      tokenInput.value = stored[settings.NAZURIN_API_TOKEN_STORAGE_KEY] || "";
      updateNazurinDependencies(savedHost, tokenInput.value);
      setVerified(stored[settings.NAZURIN_VERIFIED_STORAGE_KEY] === true);
      updateHttpWarning();
      renderNazurinHistory(stored[settings.NAZURIN_HISTORY_STORAGE_KEY]);
    } catch { showNazurin(t("nazurinReadFailed"), "error", true); }
  })();
})();
