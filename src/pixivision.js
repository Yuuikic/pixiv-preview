(() => {
  "use strict";
  if (globalThis.P2SiteSession && !globalThis.P2SiteSession.claim("pixivision.js")) return;

  function artworkIdFromLink(link) {
    try {
      const url = new URL(link.href, location.href);
      if (url.protocol !== "https:" || url.hostname !== "www.pixiv.net" ||
          url.username || url.password || url.port) return null;
      return url.pathname.match(/^\/artworks\/(\d+)\/?$/)?.[1] || null;
    } catch {
      return null;
    }
  }

  function cleanText(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  }

  function hoveredArtworkTarget(pointer) {
    if (!pointer) return null;
    // Resolve again on keypress, including after scrolling under a still pointer.
    const target = document.elementFromPoint(pointer.x, pointer.y);
    const link = target?.closest("a[href]");
    const directId = link && artworkIdFromLink(link);
    const work = target?.closest(".am__work");
    const id = directId || (work && [...work.querySelectorAll('a[href*="/artworks/"]')].map(artworkIdFromLink).find(Boolean)) || null;
    if (!id) return null;
    const title = cleanText(work?.querySelector?.(".am__work__title")?.textContent);
    const artist = cleanText(work?.querySelector?.(".am__work__user-name")?.textContent);
    return { id, url: `https://www.pixiv.net/artworks/${id}`, title, artist };
  }

  globalThis.P2LinkSubmit({
    resolveTarget: hoveredArtworkTarget,
    toUrl: (target) => target.url,
    toItem: (target) => ({ url: target.url, title: target.title, artist: target.artist }),
    duplicateKey: "alreadyQueued"
  });
})();
