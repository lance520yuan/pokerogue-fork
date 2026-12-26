import { globalManifest } from "#app/global-manifest";

export function getCachedUrl(url: string): string {
  const manifest = globalManifest;
  // Vite can supply absolute or inline URLs. Phaser may also pass an already versioned URL.
  if (!manifest || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(url) || url.includes("?")) {
    return url;
  }

  const path = url.replace(/\/{2,}/g, "/");
  const version = manifest[`/${path.replace(/^\.?\//, "")}`];
  return version ? `${path}?t=${version}` : path;
}

export function cachedFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(getCachedUrl(url), init);
}
