(() => {
  "use strict";

  const settings = globalThis.PixivPreviewSettings;
  const { t } = globalThis.P2I18n;
  globalThis.P2LinkSubmit = ({
    resolveTarget, toUrl, toItem, duplicateKey
  }) => {
    const session = globalThis.P2SiteSession;
    if (session && !session.claim("link-submit")) return;
    const listen = (target, type, callback, options) => session ? session.listen(target, type, callback, options) :
      target.addEventListener(type, callback, options);
    let shortcutCode = settings.DEFAULT_NAZURIN_SHORTCUT_CODE;
    let pointer = null;
    let active = true;
    let runtimeValid = true;
    let toast = null;
    let toastTimer = 0;
    let activeProgress = null;
    let wasProgressActive = false;
    let suppressProgressSummary = false;
    const trackedIds = new Set();

    function deactivate() {
      active = false;
      pointer = null;
      trackedIds.clear();
      activeProgress = null;
      wasProgressActive = false;
      suppressProgressSummary = false;
      clearTimeout(toastTimer);
      toast?.remove();
      toast = null;
    }

    session?.onStop(() => { runtimeValid = false; deactivate(); });

    function showToast(message, tone = "neutral", { persistent = false } = {}) {
      if (persistent && toast?.dataset?.tone === "progress" && toast.isConnected) {
        clearTimeout(toastTimer);
        toastTimer = 0;
        toast.textContent = message;
        return;
      }
      clearTimeout(toastTimer);
      toastTimer = 0;
      toast?.remove();
      toast = document.createElement("div");
      toast.className = "p2-link-submit-toast";
      toast.dataset.tone = tone;
      toast.textContent = message;
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      document.documentElement.append(toast);
      if (!persistent) {
        toastTimer = setTimeout(() => {
          toast?.remove();
          toast = null;
          if (active && activeProgress?.active && activeProgress.remaining > 0) {
            syncProgress(activeProgress);
          }
        }, 3600);
      }
    }

    function removeToast() {
      clearTimeout(toastTimer);
      toastTimer = 0;
      toast?.remove();
      toast = null;
    }

    async function send(message) {
      try {
        return await chrome.runtime.sendMessage(message);
      } catch {
        return { ok: false, status: "background-unavailable" };
      }
    }

    function failureMessage(response) {
      const keys = {
        "not-configured": "nazurinNotConfigured", "not-verified": "nazurinNotVerified",
        "permission-missing": "nazurinPermissionMissing", timeout: "nazurinTimeout",
        "network-error": "nazurinNetworkError", "http-error": "nazurinHttpError",
        "api-error": "apiError", "invalid-response": "nazurinInvalidResponse",
        "background-unavailable": "backgroundUnavailable",
        "unsupported-url": "nazurinUnsupportedUrl",
        "interrupted": "nazurinInterrupted"
      };
      return response?.message || t(keys[response?.status] || "nazurinSubmitFailed");
    }

    function reconcileTrackedHistory(history) {
      if (!Array.isArray(history) || trackedIds.size === 0) return;
      for (const entry of history) {
        if (!entry || !trackedIds.has(entry.id)) continue;
        if (entry.status === "accepted") {
          trackedIds.delete(entry.id);
          suppressProgressSummary = true;
          showToast(t("submissionSuccess"), "success");
        } else if (entry.status === "failed") {
          trackedIds.delete(entry.id);
          suppressProgressSummary = true;
          showToast(failureMessage({ status: entry.errorStatus, message: entry.errorMessage }), "error");
        }
      }
    }

    function syncProgress(progress) {
      activeProgress = progress && typeof progress === "object" ? progress : null;
      if (progress?.active && progress.remaining > 0) {
        wasProgressActive = true;
        suppressProgressSummary = false;
        const total = Math.max(progress.total || 0, (progress.completed || 0) + progress.remaining);
        const current = Math.min(total, (progress.completed || 0) + 1);
        showToast(t("nazurinProgress", { current, total }), "progress", { persistent: true });
        return;
      }
      if (wasProgressActive && progress && !progress.active && progress.total > 0) {
        wasProgressActive = false;
        if (suppressProgressSummary) {
          suppressProgressSummary = false;
          return;
        }
        const accepted = progress.accepted || 0;
        const failed = progress.failed || 0;
        if (accepted + failed > 0) {
          if (accepted === 1 && !failed) {
            showToast(t("submissionSuccess"), "success");
          } else if (!accepted && failed === 1 && progress.lastErrorStatus) {
            showToast(failureMessage({ status: progress.lastErrorStatus, message: progress.lastErrorMessage }), "error");
          } else {
            showToast(t("queueSummary", { accepted, failed, skipped: 0 }), failed ? "error" : "success");
          }
          return;
        }
      } else if (!progress?.active) {
        wasProgressActive = false;
      }
      if (!progress?.active && toast?.dataset?.tone === "progress") {
        removeToast();
      }
    }

    async function submitTarget(item) {
      const response = await send({ type: "p2-nazurin-enqueue", items: [item] });
      if (!active) return;
      if (response?.status === "background-unavailable") {
        runtimeValid = false;
        deactivate();
        showToast(t("backgroundUnavailable"), "error");
        return;
      }
      if (!response?.ok) {
        showToast(failureMessage(response), "error");
        return;
      }
      const enqueued = Array.isArray(response.enqueued) ? response.enqueued : [];
      const duplicates = Array.isArray(response.duplicates) ? response.duplicates : [];
      if (enqueued.length === 0) {
        if (duplicates.length > 0) showToast(t(duplicateKey));
        return;
      }
      for (const id of enqueued) trackedIds.add(id);
      if (!activeProgress?.active && toast?.dataset?.tone !== "progress") {
        showToast(t("nazurinQueued"));
      }
      if (chrome.storage?.local?.get) {
        try {
          const stored = await chrome.storage.local.get([
            settings.NAZURIN_HISTORY_STORAGE_KEY,
            settings.NAZURIN_PROGRESS_STORAGE_KEY
          ]);
          if (active) {
            reconcileTrackedHistory(stored?.[settings.NAZURIN_HISTORY_STORAGE_KEY]);
            if (stored?.[settings.NAZURIN_PROGRESS_STORAGE_KEY]) {
              syncProgress(stored[settings.NAZURIN_PROGRESS_STORAGE_KEY]);
            }
          }
        } catch { /* Storage changes listener will still deliver updates. */ }
      }
    }

    listen(document, "pointermove", (event) => {
      pointer = { x: event.clientX, y: event.clientY };
    }, { capture: true, passive: true });
    listen(document, "pointerover", (event) => {
      pointer = { x: event.clientX, y: event.clientY };
    }, { capture: true, passive: true });
    listen(document, "pointerout", (event) => {
      if (!event.relatedTarget) pointer = null;
    }, true);
    listen(window, "blur", () => { pointer = null; });
    listen(window, "pagehide", deactivate);
    listen(window, "pageshow", async () => {
      active = runtimeValid;
      if (active && chrome.storage?.local?.get) {
        try {
          const stored = await chrome.storage.local.get(settings.NAZURIN_PROGRESS_STORAGE_KEY);
          if (active) syncProgress(stored?.[settings.NAZURIN_PROGRESS_STORAGE_KEY]);
        } catch { /* ignore */ }
      }
    });

    listen(document, "keydown", (event) => {
      if (!active || event.defaultPrevented || event.code !== shortcutCode || event.repeat ||
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return;
      if ([event.target, document.activeElement].some((element) =>
        element?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]'))) return;
      const target = resolveTarget(pointer);
      if (!target) return;
      const item = typeof toItem === "function"
        ? toItem(target)
        : { url: typeof toUrl === "function" ? toUrl(target) : target };
      if (!item?.url) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void submitTarget(item);
    }, true);

    // Read only the shortcut here. Host and Token remain in the background script.
    let shortcutRevision = 0;
    const initialRevision = shortcutRevision;
    chrome.storage.sync.get({
      [settings.NAZURIN_SHORTCUT_STORAGE_KEY]: settings.DEFAULT_NAZURIN_SHORTCUT_CODE
    }).then((stored) => {
      if (shortcutRevision === initialRevision) shortcutCode = settings.normalizeShortcutCode(
        stored[settings.NAZURIN_SHORTCUT_STORAGE_KEY], settings.DEFAULT_NAZURIN_SHORTCUT_CODE);
    }).catch(() => {});
    if (chrome.storage?.local?.get) {
      chrome.storage.local.get(settings.NAZURIN_PROGRESS_STORAGE_KEY).then((stored) => {
        if (active) syncProgress(stored?.[settings.NAZURIN_PROGRESS_STORAGE_KEY]);
      }).catch(() => {});
    }
    const onStorageChanged = (changes, area) => {
      if (area === "sync" && changes[settings.NAZURIN_SHORTCUT_STORAGE_KEY]) {
        shortcutRevision += 1;
        shortcutCode = settings.normalizeShortcutCode(
          changes[settings.NAZURIN_SHORTCUT_STORAGE_KEY].newValue, settings.DEFAULT_NAZURIN_SHORTCUT_CODE);
      }
      if (area === "local" && active) {
        if (changes[settings.NAZURIN_HISTORY_STORAGE_KEY]) {
          reconcileTrackedHistory(changes[settings.NAZURIN_HISTORY_STORAGE_KEY].newValue);
        }
        if (changes[settings.NAZURIN_PROGRESS_STORAGE_KEY]) {
          syncProgress(changes[settings.NAZURIN_PROGRESS_STORAGE_KEY].newValue);
        }
      }
    };
    if (session) session.storageListener(onStorageChanged);
    else chrome.storage.onChanged.addListener(onStorageChanged);
  };
})();
