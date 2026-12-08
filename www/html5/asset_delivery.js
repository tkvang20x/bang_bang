// Delivery URLs for catalog images. Catalogs are SHA-256 chained and stay
// untouched; this only decides which bytes travel over the network.
//
// * webp_manifest.json (tools/webp/optimize_assets_webp.mjs) lists a lossy
//   WebP twin for heavy PNGs. It is used only when the catalog's own sha256
//   for that PNG matches the manifest, so a changed PNG never gets a stale twin.
// * Every image URL carries `?v=<sha256>`, the same key in the lobby and in
//   battle (one browser cache entry, served `immutable` by server/app.py).
// * Hashes verified this session are remembered so a later re-fetch of the
//   same bytes (served from the HTTP cache) skips the SHA-256 pass.

const MANIFEST_URL = './webp_manifest.json';
const SHA = /^[a-f0-9]{64}$/i;
let entries = null, loading = null;
const verified = new Set();

/** Load the manifest once; never fails (no manifest = original PNGs). */
export function loadAssetDelivery() {
  loading ||= fetch(MANIFEST_URL, {cache: 'no-cache'})
    .then(response => (response.ok ? response.json() : null))
    .then(value => { entries = value?.schema === 'bangbang-webp-delivery/v1' ? value.entries || {} : {}; return entries; })
    .catch(() => { entries = {}; return entries; });
  return loading;
}

function pathOf(url) {
  const at = url.search(/[?#]/);
  return at < 0 ? url : url.slice(0, at);
}

/** WebP twin {url, sha256, bytes, width, height} or null. */
export function webpVariant(asset) {
  if (!entries || !asset?.url) return null;
  const row = entries[pathOf(asset.url)];
  if (!row) return null;
  const [url, sha256, bytes, pngSha256, , width, height] = row;
  if (asset.sha256 && String(asset.sha256).toLowerCase() !== pngSha256) return null;
  if (asset.width && width && (Number(asset.width) !== width || Number(asset.height) !== height)) return null;
  return {url, sha256, bytes, width, height, logical: asset.logical, webp: true};
}

/** The URL to fetch for an asset (fetch with integrity check). */
export function deliveryAsset(asset) {
  return webpVariant(asset) || asset;
}

export function versionedUrl(url, sha256) {
  if (!url || !SHA.test(sha256 || '') || /[?&]v=/.test(url)) return url;
  return `${url}${url.includes('?') ? '&' : '?'}v=${sha256}`;
}

/** URL for <img src>/CSS: WebP twin when known, always hash-versioned. */
export function deliveryUrl(asset) {
  if (!asset) return '';
  if (typeof asset === 'string') return asset;
  const chosen = deliveryAsset(asset);
  return versionedUrl(chosen.url, chosen.sha256);
}

export function hashVerified(url, sha256) { return verified.has(`${url}|${sha256}`); }
export function markHashVerified(url, sha256) { verified.add(`${url}|${sha256}`); }

export function deliveryStats() {
  return {manifestLoaded: entries !== null, variants: entries ? Object.keys(entries).length : 0, verified: verified.size};
}

// ---------------------------------------------------------------------------
// Static portrait thumbnails (tools/webp/make_portrait_thumbs.mjs).
// Small tiles (garage list, tank selection, room cards, loading screen) show
// frame 0 as one small WebP instead of a multi-MB animated sprite sheet.
// ---------------------------------------------------------------------------
const THUMBS_URL = './portrait_thumbs.json';
let thumbs = null, thumbsLoading = null;
const thumbChecks = new WeakMap();

export function loadPortraitThumbs() {
  thumbsLoading ||= fetch(THUMBS_URL, {cache: 'no-cache'})
    .then(response => (response.ok ? response.json() : null))
    .then(value => { thumbs = value?.schema === 'bangbang-portrait-thumbs/v1' ? value.entries || {} : {}; return thumbs; })
    .catch(() => { thumbs = {}; return thumbs; });
  return thumbsLoading;
}

/**
 * Frame-0 layers of a portrait in the 200px portrait space, matching
 * M8UIAssets.createPortrait's non-native path (sequence at bitmapOffset, or
 * the static bitmap). Shared by the build tool and the client, so both derive
 * the same signature. Geometry helpers are passed in (m7_robo_hud imports us).
 */
export function portraitThumbLayers(hud, portrait, {nativeHudFrames, nativeHudFrameGeometry}) {
  if (!portrait) return null;
  const offset = portrait.bitmapOffset || [0, 0];
  const sequence = portrait.animation || hud?.effects?.[portrait.effect];
  const layers = [];
  if (sequence) {
    for (const sample of nativeHudFrames(sequence, 0, true)) {
      const geometry = nativeHudFrameGeometry(sample, offset);
      if (!geometry) continue;
      const asset = sample.asset || sample.frame.asset, url = asset?.url || sample.frame.url;
      if (!url || /\.swf(?:$|[?#])/i.test(url)) return null;
      const scale = geometry.rasterScale || 1;
      const sx = Math.round(sample.frame.sx), sy = Math.round(sample.frame.sy);
      let sw = Math.round(geometry.width * scale), sh = Math.round(geometry.height * scale);
      if (asset?.width > 0) sw = Math.min(sw, asset.width - sx);
      if (asset?.height > 0) sh = Math.min(sh, asset.height - sy);
      if (!(sw > 0 && sh > 0)) continue;
      layers.push({url: url.split('?')[0], sx, sy, sw, sh, left: geometry.left, top: geometry.top,
        width: geometry.width, height: geometry.height,
        signature: `${asset?.sha256 || url}:${sx},${sy},${sw},${sh},${geometry.left},${geometry.top}`});
    }
    return layers;
  }
  const asset = portrait.asset || portrait.source;
  if (!asset?.url || /\.swf(?:$|[?#])/i.test(asset.url)) return null;
  const width = asset.width || 200, height = asset.height || 200;
  return [{url: asset.url.split('?')[0], sx: 0, sy: 0, sw: width, sh: height, left: offset[0] || 0, top: offset[1] || 0,
    width, height, signature: `${asset.sha256 || asset.url}:static,${offset[0] || 0},${offset[1] || 0}`}];
}

/** Thumbnail entry when the build matches this catalog's portrait, else null. */
export function portraitThumbnail(hud, externalId, helpers) {
  const portrait = hud?.portraits?.[String(externalId)], entry = thumbs?.[String(externalId)];
  if (!portrait || !entry) return null;
  let checked = thumbChecks.get(portrait);
  if (checked === undefined) {
    const layers = portraitThumbLayers(hud, portrait, helpers);
    checked = layers?.length ? layers.map(layer => layer.signature).join('|') : null;
    thumbChecks.set(portrait, checked);
  }
  return checked === entry.signature ? entry : null;
}
