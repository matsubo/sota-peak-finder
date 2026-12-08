/**
 * Convert a SOTA reference (e.g. "JA/NS-001") to a URL slug (e.g. "ja-ns-001")
 */
export function summitRefToSlug(ref: string): string {
  return ref.toLowerCase().replace(/\//g, "-");
}

/**
 * Build a summit page path from a SOTA reference
 */
export function summitPath(ref: string): string {
  return `/summit/${summitRefToSlug(ref)}`;
}

/**
 * Convert a URL slug ("ja-ns-001") or a reference in any case ("ja/ns-001") to
 * a SOTA reference ("JA/NS-001"): every dash but the last one separates
 * association from region.
 */
export function summitRefFromSlug(slug: string): string {
  const parts = slug.trim().toUpperCase().split("-");
  const number = parts.pop();
  return `${parts.join("/")}-${number}`;
}
