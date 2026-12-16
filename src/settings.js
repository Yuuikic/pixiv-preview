(() => {
  "use strict";

  const STORAGE_KEY = "hoverDelayMs";
  const RESIDUE_STORAGE_KEY = "hoverResidueMs";
  const OCCLUDED_SWITCH_STORAGE_KEY = "switchOccludedArtwork";
  const ORIGINAL_UPGRADE_STORAGE_KEY = "upgradeToOriginal";
  const AUTO_ARRANGE_STORAGE_KEY = "autoArrangePinnedWindows";
  const MAX_PREVIEW_WIDTH_STORAGE_KEY = "maxPreviewWidthPx";
  const NAZURIN_API_HOST_STORAGE_KEY = "nazurinApiHost";
  const NAZURIN_API_TOKEN_STORAGE_KEY = "nazurinApiToken";
  const NAZURIN_VERIFIED_STORAGE_KEY = "nazurinConnectionVerified";
  const STICKY_SHORTCUT_STORAGE_KEY = "stickyShortcutCode";
  const NAZURIN_AUTO_HIDE_STORAGE_KEY = "nazurinAutoHide";
  const DEFAULT_NAZURIN_AUTO_HIDE = false;
  const NAZURIN_HISTORY_STORAGE_KEY = "p2NazurinHistory";
  const NAZURIN_PROGRESS_STORAGE_KEY = "p2NazurinProgress";
  const NAZURIN_HISTORY_LIMIT = 100;
  const NAZURIN_BADGE_STORAGE_KEY = "nazurinSubmittedBadge";
  const DEFAULT_NAZURIN_BADGE = true;
  const NAZURIN_ITEM_GAP_MS_STORAGE_KEY = "nazurinItemGapMs";
  const NAZURIN_BATCH_SIZE_STORAGE_KEY = "nazurinBatchSize";
  const NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY = "nazurinBatchPauseMs";
  const DEFAULT_NAZURIN_ITEM_GAP_MS = 500;
  const DEFAULT_NAZURIN_BATCH_SIZE = 5;
  const DEFAULT_NAZURIN_BATCH_PAUSE_MS = 3000;
  const MIN_NAZURIN_GAP_MS = 100;
  const MAX_NAZURIN_ITEM_GAP_MS = 10000;
  const MIN_NAZURIN_BATCH_SIZE = 0;
  const MAX_NAZURIN_BATCH_SIZE = 100;
  const MAX_NAZURIN_BATCH_PAUSE_MS = 60000;
  const COPY_SHORTCUT_STORAGE_KEY = "copyShortcutCode";
  const NAZURIN_SHORTCUT_STORAGE_KEY = "nazurinShortcutCode";
  const DEFAULT_HOVER_DELAY_MS = 500;
  const DEFAULT_HOVER_RESIDUE_MS = 500;
  const DEFAULT_OCCLUDED_SWITCH_ENABLED = true;
  const DEFAULT_ORIGINAL_UPGRADE_ENABLED = false;
  const DEFAULT_AUTO_ARRANGE_ENABLED = false;
  const DEFAULT_MAX_PREVIEW_WIDTH_PX = 720;
  const MIN_PREVIEW_WIDTH_PX = 360;
  const MAX_PREVIEW_WIDTH_PX = 1600;
  const PREVIEW_WIDTH_STEP_PX = 40;
  const MIN_HOVER_DELAY_MS = 100;
  const MAX_HOVER_DELAY_MS = 1000;
  const HOVER_DELAY_STEP_MS = 50;
  const MIN_HOVER_RESIDUE_MS = 0;
  const MAX_HOVER_RESIDUE_MS = 1000;
  const HOVER_RESIDUE_STEP_MS = 50;
  const NAZURIN_REQUEST_TIMEOUT_MS = 10000;
  const DEFAULT_STICKY_SHORTCUT_CODE = "KeyS";
  const DEFAULT_COPY_SHORTCUT_CODE = "KeyC";
  const DEFAULT_NAZURIN_SHORTCUT_CODE = "KeyD";

  function normalizeHoverDelay(value) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) {
      return DEFAULT_HOVER_DELAY_MS;
    }

    const clampedValue = Math.min(MAX_HOVER_DELAY_MS, Math.max(MIN_HOVER_DELAY_MS, numericValue));
    return Math.round(clampedValue / HOVER_DELAY_STEP_MS) * HOVER_DELAY_STEP_MS;
  }

  function normalizeOriginalUpgrade(value) {
    return value === true;
  }

  function normalizeAutoArrange(value) {
    return value === true;
  }

  function normalizeNazurinBadge(value) {
    return value !== false;
  }

  function normalizeNazurinItemGapMs(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULT_NAZURIN_ITEM_GAP_MS;
    return Math.round(Math.min(MAX_NAZURIN_ITEM_GAP_MS, Math.max(MIN_NAZURIN_GAP_MS, n)));
  }

  function normalizeNazurinBatchSize(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULT_NAZURIN_BATCH_SIZE;
    return Math.round(Math.min(MAX_NAZURIN_BATCH_SIZE, Math.max(MIN_NAZURIN_BATCH_SIZE, n)));
  }

  function normalizeNazurinBatchPauseMs(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULT_NAZURIN_BATCH_PAUSE_MS;
    return Math.round(Math.min(MAX_NAZURIN_BATCH_PAUSE_MS, Math.max(MIN_NAZURIN_GAP_MS, n)));
  }

  function normalizeMaxPreviewWidth(value) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) {
      return DEFAULT_MAX_PREVIEW_WIDTH_PX;
    }

    const clampedValue = Math.min(MAX_PREVIEW_WIDTH_PX, Math.max(MIN_PREVIEW_WIDTH_PX, numericValue));
    return Math.round(clampedValue / PREVIEW_WIDTH_STEP_PX) * PREVIEW_WIDTH_STEP_PX;
  }

  function normalizeOccludedSwitch(value) {
    return value !== false;
  }

  function normalizeHoverResidue(value) {
    const numericValue = Number(value);
    if (!Number.isFinite(numericValue)) {
      return DEFAULT_HOVER_RESIDUE_MS;
    }

    const clampedValue = Math.min(MAX_HOVER_RESIDUE_MS, Math.max(MIN_HOVER_RESIDUE_MS, numericValue));
    return Math.round(clampedValue / HOVER_RESIDUE_STEP_MS) * HOVER_RESIDUE_STEP_MS;
  }

  function normalizeNazurinApiHost(value) {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value.trim());
      const isLoopbackHttp = url.protocol === "http:" &&
        ["localhost", "127.0.0.1"].includes(url.hostname);
      if ((url.protocol !== "https:" && !isLoopbackHttp) || !url.hostname ||
          url.username || url.password || url.search || url.hash) return null;
      if (!url.pathname.endsWith("/")) url.pathname += "/";
      return url.href;
    } catch {
      return null;
    }
  }

  function normalizeNazurinApiToken(value) {
    if (typeof value !== "string") return null;
    const token = value.trim();
    return token && token.length <= 256 && !/[\s\\/?#&=%]/.test(token) ? token : null;
  }

  function buildNazurinApiEndpoint(host, token) {
    const normalizedHost = normalizeNazurinApiHost(host);
    const normalizedToken = normalizeNazurinApiToken(token);
    if (!normalizedHost || !normalizedToken) return null;
    return new URL(`./${normalizedToken}/api`, normalizedHost).href;
  }

  function getNazurinPermissionPattern(host) {
    const normalizedHost = normalizeNazurinApiHost(host);
    return normalizedHost ? `${new URL(normalizedHost).origin}/*` : null;
  }

  function isInsecureRemoteNazurinHost(host) {
    if (typeof host !== "string") return false;
    try {
      const url = new URL(host.trim());
      return url.protocol === "http:" &&
        !["localhost", "127.0.0.1"].includes(url.hostname);
    } catch {
      return false;
    }
  }

  function normalizeShortcutCode(value, fallback) {
    return typeof value === "string" && /^(?:Key[A-Z]|Digit[0-9])$/.test(value)
      ? value
      : fallback;
  }

  function shortcutCodeLabel(code) {
    const normalized = normalizeShortcutCode(code, "");
    return normalized.startsWith("Key") ? normalized.slice(3) :
      normalized.startsWith("Digit") ? normalized.slice(5) : "";
  }

  globalThis.PixivPreviewSettings = Object.freeze({
    STORAGE_KEY,
    RESIDUE_STORAGE_KEY,
    OCCLUDED_SWITCH_STORAGE_KEY,
    ORIGINAL_UPGRADE_STORAGE_KEY,
    AUTO_ARRANGE_STORAGE_KEY,
    MAX_PREVIEW_WIDTH_STORAGE_KEY,
    NAZURIN_API_HOST_STORAGE_KEY,
    NAZURIN_API_TOKEN_STORAGE_KEY,
    NAZURIN_VERIFIED_STORAGE_KEY,
    STICKY_SHORTCUT_STORAGE_KEY,
    NAZURIN_SHORTCUT_STORAGE_KEY,
    COPY_SHORTCUT_STORAGE_KEY,
    NAZURIN_AUTO_HIDE_STORAGE_KEY,
    DEFAULT_NAZURIN_AUTO_HIDE,
    NAZURIN_HISTORY_STORAGE_KEY,
    NAZURIN_PROGRESS_STORAGE_KEY,
    NAZURIN_HISTORY_LIMIT,
    NAZURIN_BADGE_STORAGE_KEY,
    DEFAULT_NAZURIN_BADGE,
    NAZURIN_ITEM_GAP_MS_STORAGE_KEY,
    NAZURIN_BATCH_SIZE_STORAGE_KEY,
    NAZURIN_BATCH_PAUSE_MS_STORAGE_KEY,
    DEFAULT_NAZURIN_ITEM_GAP_MS,
    DEFAULT_NAZURIN_BATCH_SIZE,
    DEFAULT_NAZURIN_BATCH_PAUSE_MS,
    MIN_NAZURIN_GAP_MS,
    MAX_NAZURIN_ITEM_GAP_MS,
    MIN_NAZURIN_BATCH_SIZE,
    MAX_NAZURIN_BATCH_SIZE,
    MAX_NAZURIN_BATCH_PAUSE_MS,
    DEFAULT_HOVER_DELAY_MS,
    DEFAULT_HOVER_RESIDUE_MS,
    DEFAULT_OCCLUDED_SWITCH_ENABLED,
    DEFAULT_ORIGINAL_UPGRADE_ENABLED,
    DEFAULT_AUTO_ARRANGE_ENABLED,
    DEFAULT_MAX_PREVIEW_WIDTH_PX,
    MIN_PREVIEW_WIDTH_PX,
    MAX_PREVIEW_WIDTH_PX,
    PREVIEW_WIDTH_STEP_PX,
    MIN_HOVER_DELAY_MS,
    MAX_HOVER_DELAY_MS,
    HOVER_DELAY_STEP_MS,
    MIN_HOVER_RESIDUE_MS,
    MAX_HOVER_RESIDUE_MS,
    HOVER_RESIDUE_STEP_MS,
    NAZURIN_REQUEST_TIMEOUT_MS,
    DEFAULT_STICKY_SHORTCUT_CODE,
    DEFAULT_NAZURIN_SHORTCUT_CODE,
    DEFAULT_COPY_SHORTCUT_CODE,
    normalizeHoverDelay,
    normalizeHoverResidue,
    normalizeOccludedSwitch,
    normalizeOriginalUpgrade,
    normalizeAutoArrange,
    normalizeNazurinBadge,
    normalizeNazurinItemGapMs,
    normalizeNazurinBatchSize,
    normalizeNazurinBatchPauseMs,
    normalizeMaxPreviewWidth,
    normalizeNazurinApiHost,
    normalizeNazurinApiToken,
    buildNazurinApiEndpoint,
    getNazurinPermissionPattern,
    isInsecureRemoteNazurinHost,
    normalizeShortcutCode,
    shortcutCodeLabel
  });
})();
