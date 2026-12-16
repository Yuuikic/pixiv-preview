(() => {
  "use strict";

  const MAX_ZIP_BYTES = 32 * 1024 * 1024;
  const MAX_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
  const MAX_FRAMES = 1000;
  const FETCH_TIMEOUT_MS = 15000;
  const MIN_FRAME_DELAY_MS = 16;
  const MAX_FRAME_DELAY_MS = 10000;
  const DEFAULT_FRAME_DELAY_MS = 100;
  const ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
  const EOCD_SIGNATURE = 0x06054b50;
  const CENTRAL_DIR_SIGNATURE = 0x02014b50;
  const LOCAL_HEADER_SIGNATURE = 0x04034b50;

  function isSafeEntryName(name) {
    if (!name || name.startsWith("/") || name.includes("\\") || name.includes("\0")) return false;
    return !name.split("/").includes("..");
  }

  function findEocdOffset(view, byteLength) {
    const minOffset = Math.max(0, byteLength - 65557);
    for (let offset = byteLength - 22; offset >= minOffset; offset -= 1) {
      if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
        const commentLength = view.getUint16(offset + 20, true);
        if (offset + 22 + commentLength === byteLength) return offset;
      }
    }
    return -1;
  }

  async function decompressDeflateRaw(compressedBytes, maxRemainingBytes) {
    if (typeof DecompressionStream !== "function") {
      throw new Error("Unsupported ZIP compression method: deflate");
    }
    const stream = new Blob([compressedBytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxRemainingBytes) {
          throw new Error("Ugoira archive exceeds uncompressed size limit");
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  }

  async function parseZip(arrayBuffer) {
    const isArrayBuffer = arrayBuffer instanceof ArrayBuffer ||
      Object.prototype.toString.call(arrayBuffer) === "[object ArrayBuffer]";
    if (!isArrayBuffer || arrayBuffer.byteLength < 22 || arrayBuffer.byteLength > MAX_ZIP_BYTES) {
      throw new Error("Invalid Ugoira ZIP archive");
    }
    const byteLength = arrayBuffer.byteLength;
    const view = new DataView(arrayBuffer);
    const eocdOffset = findEocdOffset(view, byteLength);
    if (eocdOffset < 0) throw new Error("Ugoira ZIP directory not found");

    const diskNumber = view.getUint16(eocdOffset + 4, true);
    const cdDisk = view.getUint16(eocdOffset + 6, true);
    const diskEntries = view.getUint16(eocdOffset + 8, true);
    const entryCount = view.getUint16(eocdOffset + 10, true);
    const cdSize = view.getUint32(eocdOffset + 12, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== entryCount ||
        entryCount === 0 || entryCount === 0xffff || entryCount > MAX_FRAMES ||
        cdSize === 0xffffffff || cdOffset === 0xffffffff || cdOffset + cdSize > eocdOffset) {
      throw new Error("Unsupported or malformed Ugoira ZIP archive");
    }

    const decoder = new TextDecoder("utf-8", { fatal: true });
    const files = new Map();
    let cursor = cdOffset;
    let totalUncompressed = 0;

    for (let i = 0; i < entryCount; i += 1) {
      if (cursor + 46 > cdOffset + cdSize || view.getUint32(cursor, true) !== CENTRAL_DIR_SIGNATURE) {
        throw new Error("Malformed Ugoira ZIP central directory");
      }
      const flags = view.getUint16(cursor + 8, true);
      if (flags & 1) throw new Error("Encrypted Ugoira ZIP entries are not supported");
      const method = view.getUint16(cursor + 10, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const uncompressedSize = view.getUint32(cursor + 24, true);
      const nameLen = view.getUint16(cursor + 28, true);
      const extraLen = view.getUint16(cursor + 30, true);
      const commentLen = view.getUint16(cursor + 32, true);
      const localHeaderOffset = view.getUint32(cursor + 42, true);

      if (cursor + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
        throw new Error("Malformed Ugoira ZIP entry header");
      }
      let name;
      try {
        name = decoder.decode(new Uint8Array(arrayBuffer, cursor + 46, nameLen));
      } catch {
        throw new Error("Invalid Ugoira ZIP filename");
      }
      cursor += 46 + nameLen + extraLen + commentLen;
      if (!isSafeEntryName(name)) throw new Error("Unsafe Ugoira ZIP entry path");
      if (name.endsWith("/")) continue;

      if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff ||
          localHeaderOffset + 30 > cdOffset ||
          view.getUint32(localHeaderOffset, true) !== LOCAL_HEADER_SIGNATURE) {
        throw new Error("Malformed Ugoira ZIP local file header");
      }
      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      if (dataStart + compressedSize > cdOffset) {
        throw new Error("Ugoira ZIP entry exceeds archive bounds");
      }

      if (totalUncompressed + uncompressedSize > MAX_UNCOMPRESSED_BYTES) {
        throw new Error("Ugoira archive exceeds uncompressed size limit");
      }

      let bytes;
      if (method === 0) {
        if (compressedSize !== uncompressedSize) {
          throw new Error("Malformed stored Ugoira ZIP entry");
        }
        bytes = new Uint8Array(arrayBuffer, dataStart, compressedSize);
        totalUncompressed += bytes.byteLength;
      } else if (method === 8) {
        bytes = await decompressDeflateRaw(
          new Uint8Array(arrayBuffer, dataStart, compressedSize),
          MAX_UNCOMPRESSED_BYTES - totalUncompressed
        );
        totalUncompressed += bytes.byteLength;
      } else {
        throw new Error(`Unsupported Ugoira ZIP compression method: ${method}`);
      }
      files.set(name, bytes);
    }

    return files;
  }

  async function defaultDecodeFrame(bytes, mimeType) {
    const blob = new Blob([bytes], { type: mimeType });
    if (typeof createImageBitmap === "function") {
      return createImageBitmap(blob);
    }
    const objectUrl = URL.createObjectURL(blob);
    try {
      const image = await new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error("Failed to decode Ugoira frame"));
        img.src = objectUrl;
      });
      return image;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  function closeBitmaps(decodedFrames) {
    for (const frame of decodedFrames) {
      try { frame.bitmap?.close?.(); } catch { /* Ignore already-closed bitmaps. */ }
    }
    decodedFrames.length = 0;
  }

  async function readResponseBuffer(response, total, onProgress) {
    if (typeof onProgress === "function" && response.body && typeof response.body.getReader === "function") {
      const reader = response.body.getReader();
      const chunks = [];
      let loaded = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            loaded += value.byteLength;
            if (loaded > MAX_ZIP_BYTES) {
              throw new Error("Ugoira ZIP exceeds maximum size");
            }
            chunks.push(value);
            onProgress({ loaded, total });
          }
        }
      } finally {
        reader.releaseLock();
      }
      const combined = new Uint8Array(loaded);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return combined.buffer;
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_ZIP_BYTES) {
      throw new Error("Ugoira ZIP exceeds maximum size");
    }
    return buffer;
  }

  async function loadUgoiraZip({ zipUrl, frames, mimeType, signal, fetchImpl, decodeFrame, onProgress } = {}) {
    if (signal?.aborted) throw new DOMException("Ugoira load cancelled", "AbortError");
    if (typeof zipUrl !== "string" || !zipUrl || !Array.isArray(frames) || frames.length === 0 || frames.length > MAX_FRAMES) {
      throw new Error("Invalid Ugoira metadata");
    }

    const safeMime = ALLOWED_MIME_TYPES.has(mimeType) ? mimeType : "image/jpeg";
    const decoder = decodeFrame || defaultDecodeFrame;
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason || "cancelled");
    signal?.addEventListener("abort", onAbort, { once: true });
    const timeout = setTimeout(() => controller.abort("timeout"), FETCH_TIMEOUT_MS);

    let buffer;
    try {
      const response = await (fetchImpl || fetch)(zipUrl, {
        mode: "cors",
        credentials: "omit",
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`Ugoira ZIP request failed: ${response.status}`);
      const contentLength = Number(response.headers?.get?.("content-length"));
      const total = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0;
      if (total > MAX_ZIP_BYTES) {
        throw new Error("Ugoira ZIP exceeds maximum size");
      }
      buffer = await readResponseBuffer(response, total, onProgress);
    } catch (error) {
      if (controller.signal.aborted && !signal?.aborted) {
        throw new Error("Ugoira ZIP request timed out");
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onAbort);
    }

    if (signal?.aborted) throw new DOMException("Ugoira load cancelled", "AbortError");
    const files = await parseZip(buffer);
    if (signal?.aborted) throw new DOMException("Ugoira load cancelled", "AbortError");

    const decodedFrames = [];
    try {
      for (const frame of frames) {
        if (signal?.aborted) throw new DOMException("Ugoira load cancelled", "AbortError");
        const fileName = typeof frame?.file === "string" ? frame.file : "";
        const bytes = files.get(fileName);
        if (!bytes) throw new Error(`Missing Ugoira frame: ${fileName}`);
        const bitmap = await decoder(bytes, safeMime);
        if (signal?.aborted) {
          bitmap?.close?.();
          throw new DOMException("Ugoira load cancelled", "AbortError");
        }
        const delayValue = Number(frame?.delay);
        const delay = Number.isFinite(delayValue) && delayValue > 0
          ? Math.max(MIN_FRAME_DELAY_MS, Math.min(MAX_FRAME_DELAY_MS, delayValue))
          : DEFAULT_FRAME_DELAY_MS;
        decodedFrames.push({ bitmap, delay });
      }
    } catch (error) {
      closeBitmaps(decodedFrames);
      throw error;
    }

    const firstBitmap = decodedFrames[0]?.bitmap;
    let disposed = false;
    return {
      frames: decodedFrames,
      width: Number(firstBitmap?.width) || 0,
      height: Number(firstBitmap?.height) || 0,
      dispose() {
        if (disposed) return;
        disposed = true;
        closeBitmaps(decodedFrames);
      }
    };
  }

  function createPlayer({ canvas, animation, onStateChange } = {}) {
    let currentAnimation = animation;
    let frameIndex = 0;
    let elapsed = 0;
    let paused = false;
    let hiddenPaused = typeof document !== "undefined" && document.hidden === true;
    let disposed = false;
    let rafId = 0;
    let lastTimestamp = null;

    const context = canvas?.getContext?.("2d") || null;

    function syncCanvasSize() {
      if (!canvas || !currentAnimation) return;
      if (currentAnimation.width > 0 && currentAnimation.height > 0) {
        canvas.width = currentAnimation.width;
        canvas.height = currentAnimation.height;
      }
    }

    function drawCurrentFrame() {
      if (disposed || !context || !currentAnimation?.frames?.length) return;
      const frame = currentAnimation.frames[frameIndex];
      if (!frame?.bitmap) return;
      context.clearRect(0, 0, canvas.width, canvas.height);
      context.drawImage(frame.bitmap, 0, 0, canvas.width, canvas.height);
    }

    function stopLoop() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastTimestamp = null;
    }

    function tick(now) {
      rafId = 0;
      if (disposed || paused || hiddenPaused || !currentAnimation?.frames?.length) return;
      if (lastTimestamp === null) {
        lastTimestamp = now;
      } else {
        const delta = Math.max(0, Math.min(now - lastTimestamp, 250));
        lastTimestamp = now;
        elapsed += delta;
        let advanced = false;
        while (elapsed >= currentAnimation.frames[frameIndex].delay) {
          elapsed -= currentAnimation.frames[frameIndex].delay;
          frameIndex = (frameIndex + 1) % currentAnimation.frames.length;
          advanced = true;
        }
        if (advanced) drawCurrentFrame();
      }
      if (!disposed && !paused && !hiddenPaused) {
        rafId = requestAnimationFrame(tick);
      }
    }

    function scheduleLoop() {
      if (disposed || paused || hiddenPaused || rafId || currentAnimation.frames.length <= 1) return;
      lastTimestamp = null;
      rafId = requestAnimationFrame(tick);
    }

    const handleVisibilityChange = () => {
      if (disposed) return;
      hiddenPaused = Boolean(document.hidden);
      if (hiddenPaused) {
        stopLoop();
      } else if (!paused) {
        scheduleLoop();
      }
    };

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    syncCanvasSize();
    drawCurrentFrame();

    return {
      start() {
        if (disposed) return;
        paused = false;
        hiddenPaused = typeof document !== "undefined" && document.hidden === true;
        drawCurrentFrame();
        scheduleLoop();
        onStateChange?.(paused);
      },
      pause() {
        if (disposed || paused) return;
        paused = true;
        stopLoop();
        onStateChange?.(paused);
      },
      resume() {
        if (disposed || !paused) return;
        paused = false;
        scheduleLoop();
        onStateChange?.(paused);
      },
      toggle() {
        if (paused) this.resume();
        else this.pause();
        return paused;
      },
      isPaused() {
        return paused;
      },
      setAnimation(nextAnimation) {
        if (disposed || !nextAnimation?.frames?.length) {
          nextAnimation?.dispose?.();
          return;
        }
        const previous = currentAnimation;
        currentAnimation = nextAnimation;
        frameIndex = frameIndex % currentAnimation.frames.length;
        elapsed = 0;
        syncCanvasSize();
        drawCurrentFrame();
        previous?.dispose?.();
        if (!paused && !hiddenPaused) scheduleLoop();
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        stopLoop();
        if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
          document.removeEventListener("visibilitychange", handleVisibilityChange);
        }
        currentAnimation?.dispose?.();
        currentAnimation = null;
      }
    };
  }

  globalThis.P2Ugoira = Object.freeze({
    MAX_ZIP_BYTES,
    MAX_UNCOMPRESSED_BYTES,
    MAX_FRAMES,
    parseZip,
    loadUgoiraZip,
    createPlayer
  });
})();
