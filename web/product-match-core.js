/** Product-photo candidates only: a smaller distance means a closer visual
 * match. Neither distances nor candidate order establish that two products
 * are the same; the operator must confirm the product and view.
 */

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' ? value.trim() : '';
const searchIdentity = value => typeof value === 'string' && /^[a-f\d]{64}$/i.test(value) ? value.toLowerCase() : '';

// Catalogue images may be site-relative files, HTTP(S) images or embedded
// raster photos from a local template. Do not pass executable URL schemes,
// control-character-obfuscated schemes or SVG/HTML data through to the UI.
function photoURL(value) {
  const url = text(value);
  if (!url || /[\u0000-\u001f\u007f\\]/.test(url)) return '';
  if (/^data:/i.test(url)) {
    return /^data:image\/(?:png|jpe?g|webp|gif|bmp|avif);base64,[a-z\d+/]+={0,2}$/i.test(url) ? url : '';
  }
  if (/^[a-z][a-z\d+.-]*:/i.test(url) && !/^https?:\/\//i.test(url)) return '';
  try {
    const parsed = new URL(url, 'https://catalogue.invalid/');
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? url : '';
  } catch { return ''; }
}

function referenceRecord(value) {
  if (!isRecord(value)) return null;
  const productId = text(value.productId), viewId = text(value.viewId), image = photoURL(value.image);
  if (!productId || !viewId || !image) return null;
  const thumbnail = photoURL(value.thumbnail) || image, searchId = searchIdentity(value.searchId);
  return {
    productId, viewId, image,
    thumbnail,
    label: text(value.label),
    productName: text(value.productName),
    sku: text(value.sku),
    variant: text(value.variant),
    category: text(value.category),
    catalogEntryKind: text(value.catalogEntryKind),
    sourceFile: text(value.sourceFile),
    ...(searchId ? {searchId} : {}),
    sourceKey: JSON.stringify([productId, viewId, image, thumbnail, searchId]),
  };
}

/** Flatten each product's available views without merging products by SKU or
 * photo URL. Repeated product/view pairs keep the first valid record.
 * Invalid catalogue entries are ignored, leaving the original data untouched.
 */
export function catalogueReferences(products) {
  if (!Array.isArray(products)) return [];
  const references = [], seen = new Set();
  for (const product of products) {
    if (!isRecord(product)) continue;
    const productId = text(product.id);
    if (!productId) continue;
    const metadata = {
      productId,
      productName: text(product.name) || text(product.displayName) || text(product.sku) || productId,
      sku: text(product.sku), variant: text(product.variant), category: text(product.category),
      catalogEntryKind: text(product.catalogEntryKind), sourceFile: text(product.sourceFile),
    };
    const views = Array.isArray(product.views) ? product.views.filter(view =>
      isRecord(view) && text(view.id) && photoURL(view.image)) : [];
    const available = views.length ? views : [{
      id: text(product.defaultViewId) || productId,
      image: product.image,
      thumbnail: product.thumbnail,
      searchId: product.searchId,
      sourceFile: product.sourceFile,
      label: '默认视角',
    }];
    for (const view of available) {
      const reference = referenceRecord({
        ...metadata, viewId: view.id, image: view.image,
        thumbnail: view.thumbnail, label: text(view.label) || '默认视角',
        searchId: view.searchId, sourceFile: text(view.sourceFile) || metadata.sourceFile,
        catalogEntryKind: text(view.catalogEntryKind) || metadata.catalogEntryKind,
      });
      if (!reference) continue;
      const key = JSON.stringify([reference.productId, reference.viewId]);
      if (seen.has(key)) continue;
      seen.add(key); references.push(reference);
    }
  }
  return references;
}

/** Join native feature distances to all catalogue mappings, then keep the
 * best view for each product. The same image-content id may belong to several
 * products: every mapping remains eligible. Invalid/unknown native ids and
 * non-finite or negative distances are ignored. Ties retain catalogue order.
 */
export function rankProductMatches(references, matches, { limit = 5 } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('候选数量必须是非负整数');
  if (!limit || !Array.isArray(references) || !Array.isArray(matches)) return [];
  const distances = new Map();
  for (const match of matches) {
    if (!isRecord(match)) continue;
    const id = text(match.id), distance = match.distance;
    if (!id || typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0) continue;
    if (!distances.has(id) || distance < distances.get(id)) distances.set(id, distance);
  }
  const best = new Map();
  for (let order = 0; order < references.length; order++) {
    const source = references[order];
    if (!isRecord(source)) continue;
    const id = text(source.id), reference = referenceRecord(source);
    if (!reference || !distances.has(id)) continue;
    const distance = distances.get(id), current = best.get(reference.productId);
    if (!current || distance < current.distance) best.set(reference.productId, {
      ...reference, id, distance, order: current?.order ?? order,
    });
  }
  return [...best.values()].sort((a, b) => a.distance - b.distance || a.order - b.order)
    .slice(0, limit).map(({ order, ...candidate }) => candidate);
}

/** Return a nonempty pixel crop, clipping touched fractional pixels to the
 * image. An omitted crop means the full image. Invalid dimensions/rectangles
 * and rectangles entirely outside the image throw RangeError.
 */
export function normalizeProductCrop(rect, width, height) {
  if (![width, height].every(value => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError('图片宽高必须是正整数');
  }
  const crop = rect == null ? { x: 0, y: 0, width, height } : rect;
  if (!isRecord(crop) || !['x', 'y', 'width', 'height'].every(key =>
    typeof crop[key] === 'number' && Number.isFinite(crop[key])) ||
    crop.width <= 0 || crop.height <= 0 ||
    !Number.isFinite(crop.x + crop.width) || !Number.isFinite(crop.y + crop.height)) {
    throw new RangeError('请选择有效的商品范围');
  }
  const clamp = (value, maximum) => Math.max(0, Math.min(maximum, value));
  const x = clamp(Math.floor(crop.x), width), y = clamp(Math.floor(crop.y), height);
  const right = clamp(Math.ceil(crop.x + crop.width), width);
  const bottom = clamp(Math.ceil(crop.y + crop.height), height);
  if (right <= x || bottom <= y) throw new RangeError('商品范围与图片没有交集');
  return { x, y, width: right - x, height: bottom - y };
}
