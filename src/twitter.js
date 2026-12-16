(() => {
  "use strict";
  if (globalThis.P2SiteSession && !globalThis.P2SiteSession.claim("twitter.js")) return;

  const tweetSelector = 'article[data-testid="tweet"]';

  function tweetUrlFromLink(link) {
    try {
      const url = new URL(link.href, location.href);
      if (url.protocol !== "https:" ||
          !["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.x.com", "mobile.twitter.com"].includes(url.hostname)) return null;
      return globalThis.P2NazurinSites.targetUrl(url.href);
    } catch {
      return null;
    }
  }

  function cleanText(value) {
    return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  }

  function extractTweetMeta(article, url) {
    let artist = "";
    let title = "";
    if (article) {
      const nameNode = article.querySelector?.('[data-testid="User-Name"]');
      const rawName = cleanText(nameNode?.textContent);
      if (rawName) artist = rawName.split("·")[0].trim().slice(0, 48);
      title = cleanText(article.querySelector?.('[data-testid="tweetText"]')?.textContent).slice(0, 80);
    }
    if (!artist && url) {
      try {
        const handle = new URL(url).pathname.match(/^\/([a-zA-Z0-9_]{1,15})\/status\//)?.[1];
        if (handle) artist = `@${handle}`;
      } catch { /* ignore */ }
    }
    return { url, title, artist };
  }

  function hoveredTweetTarget(pointer) {
    if (!pointer) return null;
    // Resolve at keypress time: X can recycle timeline nodes or scroll under the pointer.
    const target = document.elementFromPoint(pointer.x, pointer.y);
    const article = target?.closest(tweetSelector);
    if (!article) return null;
    const links = [...article.querySelectorAll('a[href*="/status/"]')].filter((link) =>
      link.closest(tweetSelector) === article &&
      !link.closest('[data-testid="tweetText"], [data-testid="quoteTweet"]') &&
      !link.parentElement?.closest('[role="link"]'));
    // The timestamp belongs to the outer tweet, even when hovering a quote or retweet.
    const permalink = links.find((link) => link.querySelector("time") && tweetUrlFromLink(link));
    const url = permalink ? tweetUrlFromLink(permalink) :
      links.map(tweetUrlFromLink).find(Boolean) || null;
    return url ? extractTweetMeta(article, url) : null;
  }

  function currentTweetTarget() {
    // Read on every keypress: navigating tweet details or X's photo viewer
    // changes the URL without reloading this content script.
    const url = new URL(location.href);
    if (!/^\/(?:[a-z0-9_]{1,15}|i\/web)\/status\/\d+(?:\/(?:photo|video)\/\d+)?\/?$/i.test(url.pathname)) return null;
    const canonical = tweetUrlFromLink({ href: url.href });
    if (!canonical) return null;
    const article = document.querySelector?.(tweetSelector) || null;
    return extractTweetMeta(article, canonical);
  }

  globalThis.P2LinkSubmit({
    resolveTarget: (pointer) => currentTweetTarget() || hoveredTweetTarget(pointer),
    toUrl: (target) => target.url,
    toItem: (target) => target,
    duplicateKey: "tweetAlreadyQueued"
  });
})();
