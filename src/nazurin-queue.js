(() => {
  "use strict";

  const settings = globalThis.PixivPreviewSettings;
  const sites = globalThis.P2NazurinSites;
  const DEFAULT_BATCH_SIZE = settings?.DEFAULT_NAZURIN_BATCH_SIZE ?? 5;
  const DEFAULT_BATCH_PAUSE_MS = settings?.DEFAULT_NAZURIN_BATCH_PAUSE_MS ?? 3000;
  const QUEUE_GAP_MS = settings?.DEFAULT_NAZURIN_ITEM_GAP_MS ?? 500;
  const GLOBAL_FAILURES = new Set(["not-configured", "not-verified", "permission-missing"]);
  const VALID_STATUSES = new Set(["queued", "sending", "accepted", "failed"]);

  function workKeyFromUrl(value) {
    const canonical = sites?.targetUrl?.(value);
    if (!canonical) return null;
    const site = sites.siteForUrl(canonical);
    if (!site) return null;
    let pathname;
    try {
      pathname = new URL(canonical).pathname;
    } catch {
      return null;
    }
    const match = site === "pixiv" ? pathname.match(/^\/artworks\/(\d+)$/) :
      site === "danbooru" ? pathname.match(/^\/posts\/(\d+)$/) :
      (site === "yandere" || site === "konachan") ? pathname.match(/^\/post\/show\/(\d+)$/) :
      site === "zerochan" ? pathname.match(/^\/(\d+)$/) :
      site === "twitter" ? pathname.match(/\/status\/(\d+)$/) :
      null;
    if (!match) return null;
    return { site, workKey: `${site}:${match[1]}`, url: canonical };
  }

  function makeEntryId() {
    return `naz-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function cloneEntry(entry) {
    return { ...entry };
  }

  function sanitizeText(value, maxLength) {
    if (typeof value !== "string") return "";
    return value.replace(/[\r\n\t\s]+/g, " ").trim().slice(0, maxLength);
  }

  function cleanPixivEntryMeta(site, title, artist) {
    let cleanTitle = typeof title === "string" ? title.replace(/[\r\n\t\s]+/g, " ").trim() : "";
    let cleanArtist = sanitizeText(artist, 48);
    if (site === "pixiv" && cleanTitle) {
      const noPixiv = cleanTitle.replace(/\s*[-–]\s*pixiv$/i, "").trim();
      const suffixMatch = noPixiv.match(
        /^(.*?)\s+[-–]\s+(.+?)(?:的插[画畫]|的漫[画畫]|のイラスト|のマンガ|'s\s+(?:illustrations?|manga|artworks?|art))$/i
      );
      let strippedDecor = noPixiv !== cleanTitle;
      if (suffixMatch) {
        cleanTitle = suffixMatch[1].trim();
        if (!cleanArtist) cleanArtist = sanitizeText(suffixMatch[2], 48);
        strippedDecor = true;
      } else if (cleanArtist) {
        const escapedArtist = cleanArtist.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const nextTitle = noPixiv.replace(new RegExp(`\\s+[-–]\\s+${escapedArtist}$`), "").trim();
        if (nextTitle !== noPixiv) {
          cleanTitle = nextTitle;
          strippedDecor = true;
        }
      } else {
        cleanTitle = noPixiv;
      }
      if (strippedDecor) {
        cleanTitle = cleanTitle.replace(/^#\S+\s+(?=\S)/, "").trim();
      }
    }
    return {
      title: sanitizeText(cleanTitle, 80),
      artist: cleanArtist
    };
  }

  function create({
    storage,
    submit,
    onProgressChange,
    getPacing,
    gapMs,
    batchSize,
    batchPauseMs,
    limit = settings.NAZURIN_HISTORY_LIMIT
  } = {}) {
    const historyKey = settings.NAZURIN_HISTORY_STORAGE_KEY;
    const progressKey = settings.NAZURIN_PROGRESS_STORAGE_KEY;
    let history = [];
    let batch = { total: 0, accepted: 0, failed: 0, lastErrorStatus: null, lastErrorMessage: "" };
    let processing = false;
    let currentEntry = null;
    let currentController = null;
    let gapTimer = 0;
    let gapResolve = null;

    function resetBatch(total = 0) {
      batch = { total, accepted: 0, failed: 0, lastErrorStatus: null, lastErrorMessage: "" };
    }

    function buildProgress() {
      const remaining = history.filter((entry) => entry.status === "queued" || entry.status === "sending").length;
      const active = remaining > 0;
      const completed = batch.accepted + batch.failed;
      const total = active ? Math.max(batch.total, completed + remaining) : batch.total;
      return {
        active,
        total,
        completed,
        accepted: batch.accepted,
        failed: batch.failed,
        remaining,
        lastErrorStatus: batch.lastErrorStatus,
        lastErrorMessage: batch.lastErrorMessage,
        updatedAt: Date.now()
      };
    }

    async function persist() {
      trimHistory();
      const progress = buildProgress();
      if (storage?.set) {
        try {
          await storage.set({
            [historyKey]: history.map(cloneEntry),
            [progressKey]: progress
          });
        } catch {
          /* Best-effort persistence; in-memory queue continues. */
        }
      }
      try {
        onProgressChange?.(progress);
      } catch { /* Ignore badge callback failures. */ }
    }

    function trimHistory() {
      const active = [];
      const completed = [];
      for (const entry of history) {
        if (entry.status === "queued" || entry.status === "sending") active.push(entry);
        else completed.push(entry);
      }
      const remainingSlots = Math.max(0, limit - active.length);
      const keptCompleted = new Set(completed.slice(0, remainingSlots));
      history = history.filter((entry) =>
        entry.status === "queued" || entry.status === "sending" || keptCompleted.has(entry)
      );
    }

    function nextQueuedEntry() {
      let best = null;
      for (let i = history.length - 1; i >= 0; i -= 1) {
        const entry = history[i];
        if (entry.status !== "queued") continue;
        if (!best || entry.createdAt < best.createdAt) best = entry;
      }
      return best;
    }

    function clearGapTimer() {
      if (gapTimer) {
        clearTimeout(gapTimer);
        gapTimer = 0;
      }
      if (gapResolve) {
        const resolve = gapResolve;
        gapResolve = null;
        resolve();
      }
    }

    function resolvePacing() {
      const dynamic = typeof getPacing === "function" ? getPacing() : null;
      const rawGap = gapMs !== undefined ? gapMs : (dynamic?.itemGapMs ?? QUEUE_GAP_MS);
      const itemGapMs = Math.max(0, Number.isFinite(Number(rawGap)) ? Number(rawGap) : QUEUE_GAP_MS);

      const defaultBatchSize = gapMs !== undefined && itemGapMs === 0 && batchSize === undefined && !dynamic
        ? 0
        : DEFAULT_BATCH_SIZE;
      const rawBatchSize = batchSize !== undefined ? batchSize : (dynamic?.batchSize ?? defaultBatchSize);
      const resolvedBatchSize = Math.max(0, Math.round(Number.isFinite(Number(rawBatchSize)) ? Number(rawBatchSize) : defaultBatchSize));

      const rawPause = batchPauseMs !== undefined ? batchPauseMs : (dynamic?.batchPauseMs ?? DEFAULT_BATCH_PAUSE_MS);
      const resolvedBatchPauseMs = Math.max(0, Number.isFinite(Number(rawPause)) ? Number(rawPause) : DEFAULT_BATCH_PAUSE_MS);
      return { itemGapMs, batchSize: resolvedBatchSize, batchPauseMs: resolvedBatchPauseMs };
    }

    function waitDelay(delayMs) {
      const ms = Math.max(0, Number(delayMs) || 0);
      if (ms <= 0) return Promise.resolve();
      return new Promise((resolve) => {
        gapResolve = resolve;
        gapTimer = setTimeout(() => {
          gapTimer = 0;
          gapResolve = null;
          resolve();
        }, ms);
      });
    }

    async function initialize() {
      if (!storage?.get) return;
      let stored;
      try {
        stored = await storage.get(historyKey);
      } catch {
        return;
      }
      const raw = stored?.[historyKey];
      if (!Array.isArray(raw) || raw.length === 0) return;

      const now = Date.now();
      let modified = false;
      const sanitized = [];
      const seenActiveUrls = new Set();

      for (const item of raw) {
        if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id ||
            !VALID_STATUSES.has(item.status)) {
          modified = true;
          continue;
        }
        const identity = workKeyFromUrl(item.url);
        if (!identity) {
          modified = true;
          continue;
        }
        let status = item.status;
        let errorStatus = typeof item.errorStatus === "string" ? item.errorStatus : null;
        let errorMessage = typeof item.errorMessage === "string" ? item.errorMessage : "";
        let updatedAt = Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : now;
        const createdAt = Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : updatedAt;
        const sourceOrigin = typeof item.sourceOrigin === "string" && item.sourceOrigin ? item.sourceOrigin : null;

        if (status === "sending") {
          status = "failed";
          errorStatus = "interrupted";
          errorMessage = "";
          updatedAt = now;
          modified = true;
        }
        if (status === "queued") {
          if (seenActiveUrls.has(identity.url)) {
            modified = true;
            continue;
          }
          seenActiveUrls.add(identity.url);
        }

        const rawTitle = sanitizeText(item.title, 80);
        const rawArtist = sanitizeText(item.artist, 48);
        const meta = cleanPixivEntryMeta(identity.site, item.title, item.artist);
        if (meta.title !== rawTitle || meta.artist !== rawArtist) {
          modified = true;
        }

        sanitized.push({
          id: item.id,
          workKey: identity.workKey,
          site: identity.site,
          url: identity.url,
          title: meta.title,
          artist: meta.artist,
          sourceOrigin,
          status,
          errorStatus,
          errorMessage,
          createdAt,
          updatedAt
        });
      }

      const preTrimLength = sanitized.length;
      history = sanitized;
      trimHistory();
      const queuedCount = history.filter((entry) => entry.status === "queued").length;
      if (queuedCount > 0) resetBatch(queuedCount);
      if (history.length !== preTrimLength) modified = true;
      if (modified) await persist();
      if (nextQueuedEntry()) void processLoop();
    }

    const ready = initialize();

    async function processLoop() {
      if (processing) return;
      processing = true;
      let needsGap = false;
      let sentCount = 0;
      try {
        while (true) {
          let entry = nextQueuedEntry();
          if (!entry) break;
          if (needsGap) {
            const pacing = resolvePacing();
            const delayMs = sentCount > 0 && pacing.batchSize > 0 && sentCount % pacing.batchSize === 0
              ? pacing.batchPauseMs
              : pacing.itemGapMs;
            await waitDelay(delayMs);
            entry = nextQueuedEntry();
            if (!entry) break;
          }
          const controller = new AbortController();
          currentEntry = entry;
          currentController = controller;
          entry.status = "sending";
          entry.updatedAt = Date.now();
          await persist();

          let response;
          try {
            response = await submit({
              artworkUrl: entry.url,
              sourceUrl: entry.sourceOrigin,
              signal: controller.signal
            });
          } catch {
            response = { ok: false, status: "network-error" };
          } finally {
            if (currentEntry === entry) currentEntry = null;
            if (currentController === controller) currentController = null;
          }

          if (entry.status !== "sending") {
            needsGap = true;
            continue;
          }

          const settledAt = Date.now();
          if (response?.ok && response.status === "accepted") {
            entry.status = "accepted";
            entry.errorStatus = null;
            entry.errorMessage = "";
            entry.updatedAt = settledAt;
            batch.accepted += 1;
            await persist();
          } else {
            const failureStatus = typeof response?.status === "string" ? response.status : "network-error";
            entry.status = "failed";
            entry.errorStatus = failureStatus;
            entry.errorMessage = typeof response?.message === "string" ? response.message : "";
            entry.updatedAt = settledAt;
            batch.failed += 1;
            batch.lastErrorStatus = failureStatus;
            batch.lastErrorMessage = entry.errorMessage;
            if (GLOBAL_FAILURES.has(failureStatus)) {
              for (const queued of history) {
                if (queued.status === "queued") {
                  queued.status = "failed";
                  queued.errorStatus = failureStatus;
                  queued.errorMessage = "";
                  queued.updatedAt = settledAt;
                  batch.failed += 1;
                }
              }
              await persist();
              break;
            }
            await persist();
          }
          sentCount += 1;
          needsGap = true;
        }
      } finally {
        processing = false;
        currentEntry = null;
        currentController = null;
        clearGapTimer();
      }
    }

    return {
      ready,
      async enqueue(urls, { sourceOrigin = null } = {}) {
        await ready;
        const list = Array.isArray(urls) ? urls : [urls];
        const hadActive = history.some((entry) => entry.status === "queued" || entry.status === "sending");
        const activeUrls = new Set(
          history.filter((entry) => entry.status === "queued" || entry.status === "sending").map((entry) => entry.url)
        );
        const seenInBatch = new Set();
        const addedEntries = [];
        const duplicates = [];
        const baseNow = Date.now();

        for (const rawItem of list) {
          const rawUrl = typeof rawItem === "string" ? rawItem : rawItem?.url;
          const identity = workKeyFromUrl(rawUrl);
          if (!identity) continue;
          if (seenInBatch.has(identity.url)) continue;
          seenInBatch.add(identity.url);
          if (activeUrls.has(identity.url)) {
            duplicates.push(identity.url);
            continue;
          }
          activeUrls.add(identity.url);
          history = history.filter((entry) => entry.url !== identity.url);
          const createdAt = baseNow + addedEntries.length;
          const meta = cleanPixivEntryMeta(
            identity.site,
            typeof rawItem === "object" ? rawItem?.title : "",
            typeof rawItem === "object" ? rawItem?.artist : ""
          );
          addedEntries.push({
            id: makeEntryId(),
            workKey: identity.workKey,
            site: identity.site,
            url: identity.url,
            title: meta.title,
            artist: meta.artist,
            sourceOrigin: typeof sourceOrigin === "string" && sourceOrigin ? sourceOrigin : null,
            status: "queued",
            errorStatus: null,
            errorMessage: "",
            createdAt,
            updatedAt: createdAt
          });
        }

        if (addedEntries.length > 0) {
          if (!hadActive) resetBatch(addedEntries.length);
          else batch.total += addedEntries.length;
          history.unshift(...addedEntries.slice().reverse());
          await persist();
          void processLoop();
        }

        return {
          ok: true,
          enqueued: addedEntries.map((entry) => entry.id),
          entries: addedEntries.map(cloneEntry),
          duplicates
        };
      },

      async list() {
        await ready;
        return history.map(cloneEntry);
      },

      async retry(ids = null) {
        await ready;
        const targetIds = Array.isArray(ids) ? new Set(ids) : null;
        const hadActive = history.some((entry) => entry.status === "queued" || entry.status === "sending");
        const matched = [];
        const rest = [];
        const activeUrls = new Set(
          history.filter((entry) => entry.status === "queued" || entry.status === "sending").map((entry) => entry.url)
        );

        for (const entry of history) {
          if (entry.status === "failed" && (!targetIds || targetIds.has(entry.id)) && !activeUrls.has(entry.url)) {
            activeUrls.add(entry.url);
            matched.push(entry);
          } else {
            rest.push(entry);
          }
        }

        if (matched.length === 0) return { ok: true, retried: [] };

        const baseNow = Date.now();
        // Re-enqueue in chronological order of original selection while keeping newest at front.
        const ordered = matched.slice().reverse();
        const requeued = ordered.map((entry, index) => ({
          ...entry,
          status: "queued",
          sourceOrigin: null,
          errorStatus: null,
          errorMessage: "",
          createdAt: baseNow + index,
          updatedAt: baseNow + index
        }));
        if (!hadActive) resetBatch(requeued.length);
        else batch.total += requeued.length;
        history = [...requeued.slice().reverse(), ...rest];
        await persist();
        void processLoop();
        return { ok: true, retried: requeued.map((entry) => entry.id) };
      },

      async clear() {
        await ready;
        const before = history.length;
        history = history.filter((entry) => entry.status === "queued" || entry.status === "sending");
        const hasActive = history.length > 0;
        const hadBatchSummary = !hasActive && batch.total > 0;
        if (hadBatchSummary) resetBatch(0);
        if (history.length !== before || hadBatchSummary) await persist();
        return { ok: true, remaining: history.length };
      },

      async cancelByOrigin(origin) {
        await ready;
        if (!origin) return { cancelled: 0 };
        let cancelled = 0;
        const now = Date.now();
        if (currentEntry && currentEntry.sourceOrigin === origin) {
          currentController?.abort("cancelled");
        }
        for (const entry of history) {
          if ((entry.status === "queued" || entry === currentEntry) && entry.sourceOrigin === origin) {
            entry.status = "failed";
            entry.errorStatus = "permission-missing";
            entry.errorMessage = "";
            entry.updatedAt = now;
            cancelled += 1;
            batch.failed += 1;
            batch.lastErrorStatus = "permission-missing";
            batch.lastErrorMessage = "";
          }
        }
        if (cancelled > 0) {
          if (!nextQueuedEntry()) clearGapTimer();
          await persist();
        }
        return { cancelled };
      },

      async recordDirectResult({ url, sourceOrigin = null, title = "", artist = "", response } = {}) {
        await ready;
        const identity = workKeyFromUrl(url);
        if (!identity) return null;
        const now = Date.now();
        const accepted = Boolean(response?.ok && response.status === "accepted");
        const meta = cleanPixivEntryMeta(identity.site, title, artist);
        const entry = {
          id: makeEntryId(),
          workKey: identity.workKey,
          site: identity.site,
          url: identity.url,
          title: meta.title,
          artist: meta.artist,
          sourceOrigin: typeof sourceOrigin === "string" && sourceOrigin ? sourceOrigin : null,
          status: accepted ? "accepted" : "failed",
          errorStatus: accepted ? null : (typeof response?.status === "string" ? response.status : "network-error"),
          errorMessage: accepted ? "" : (typeof response?.message === "string" ? response.message : ""),
          createdAt: now,
          updatedAt: now
        };
        history = [entry, ...history.filter((existing) =>
          existing.url !== identity.url || existing.status === "queued" || existing.status === "sending"
        )];
        await persist();
        return cloneEntry(entry);
      }
    };
  }

  globalThis.P2NazurinQueue = Object.freeze({
    QUEUE_GAP_MS,
    workKeyFromUrl,
    create
  });
})();
