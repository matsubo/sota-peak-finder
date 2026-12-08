/**
 * Pure query-building helpers for the summit database.
 *
 * Kept separate from sotaDatabase.ts so the interesting logic -- which filters
 * become SQL, how the spatial pre-filter is sized -- can be tested without
 * booting SQLite WASM in a browser.
 */

type SummitSortColumn = "name" | "altitude" | "points" | "activations" | "ref";
type SummitSortOrder = "asc" | "desc";

export interface SummitSearchFilters {
  association?: string;
  region?: string;
  country?: string;
  minAltitude?: number;
  maxAltitude?: number;
  minPoints?: number;
  maxPoints?: number;
  minActivations?: number;
  maxActivations?: number;
  searchText?: string;
  /** Ref prefix such as "W6/" (an association) or "W6/CT-" (a region). */
  refPrefix?: string;
  /** ISO date; when set, summits retired before it are excluded. */
  currentOn?: string;
  sortBy?: SummitSortColumn;
  sortOrder?: SummitSortOrder;
}

export interface SummitSearchQuery {
  whereClause: string;
  bindings: (string | number)[];
  orderByClause: string;
}

const SORT_COLUMNS: readonly SummitSortColumn[] = [
  "name",
  "altitude",
  "points",
  "activations",
  "ref",
];
const SORT_ORDERS: readonly SummitSortOrder[] = ["asc", "desc"];

const DEFAULT_SORT_COLUMN: SummitSortColumn = "name";
const DEFAULT_SORT_ORDER: SummitSortOrder = "asc";

/**
 * ORDER BY cannot use bound parameters, so these two values are interpolated
 * into the statement. Every caller currently validates them, but this is the
 * last point before they reach SQL, so the allowlist belongs here as well.
 */
function safeSortColumn(value: string | undefined): SummitSortColumn {
  return SORT_COLUMNS.includes(value as SummitSortColumn)
    ? (value as SummitSortColumn)
    : DEFAULT_SORT_COLUMN;
}

function safeSortOrder(value: string | undefined): SummitSortOrder {
  return SORT_ORDERS.includes(value as SummitSortOrder)
    ? (value as SummitSortOrder)
    : DEFAULT_SORT_ORDER;
}

export function buildSummitSearchQuery(filters: SummitSearchFilters): SummitSearchQuery {
  const clauses: string[] = [];
  const bindings: (string | number)[] = [];

  const addClause = (clause: string, ...values: (string | number)[]) => {
    clauses.push(clause);
    bindings.push(...values);
  };

  if (filters.country) {
    // Associations are stored either as the bare country or as "Country - Region".
    addClause("(association = ? OR association LIKE ?)", filters.country, `${filters.country} - %`);
  }
  if (filters.association) addClause("association = ?", filters.association);
  if (filters.region) addClause("region = ?", filters.region);
  if (filters.refPrefix) addClause("ref >= ? AND ref < ?", ...refPrefixRange(filters.refPrefix));

  // Explicit undefined checks: zero is a meaningful bound, especially
  // `maxActivations: 0` for finding unactivated summits.
  if (filters.minAltitude !== undefined) addClause("altitude >= ?", filters.minAltitude);
  if (filters.maxAltitude !== undefined) addClause("altitude <= ?", filters.maxAltitude);
  if (filters.minPoints !== undefined) addClause("points >= ?", filters.minPoints);
  if (filters.maxPoints !== undefined) addClause("points <= ?", filters.maxPoints);
  if (filters.minActivations !== undefined) addClause("activations >= ?", filters.minActivations);
  if (filters.maxActivations !== undefined) addClause("activations <= ?", filters.maxActivations);

  const searchText = filters.searchText?.trim();
  if (searchText) {
    const pattern = `%${searchText}%`;
    addClause("(ref LIKE ? OR name LIKE ?)", pattern, pattern);
  }
  if (filters.currentOn) addClause(CURRENT, filters.currentOn);

  return {
    whereClause: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "",
    bindings,
    orderByClause: `ORDER BY ${safeSortColumn(filters.sortBy)} ${safeSortOrder(
      filters.sortOrder,
    ).toUpperCase()}`,
  };
}

export interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

const KM_PER_DEGREE_LATITUDE = 111;

/**
 * Bounding box used to pre-filter candidates via the R*Tree index before exact
 * distances are computed. Longitude degrees shrink towards the poles, so the
 * span is widened by 1/cos(latitude) to keep the box covering the full radius.
 */
export function boundingBox(lat: number, lon: number, radiusKm: number): BoundingBox {
  const latDelta = radiusKm / KM_PER_DEGREE_LATITUDE;
  const lonDelta = radiusKm / (KM_PER_DEGREE_LATITUDE * Math.cos((lat * Math.PI) / 180));

  return {
    minLat: lat - latDelta,
    maxLat: lat + latDelta,
    minLon: lon - lonDelta,
    maxLon: lon + lonDelta,
  };
}

/** Columns read into a SotaSummit, validity dates included. */
export const SUMMIT_COLUMNS =
  "id, ref, name, lat, lon, altitude, points, activations, bonus, association, region, valid_from AS validFrom, valid_to AS validTo";

/** A summit is current while its valid_to (an ISO date) has not passed. */
const CURRENT = "(valid_to IS NULL OR valid_to >= ?)";

/** SQL plus positional bindings, runnable by both sqlite-wasm and bun:sqlite. */
export interface BoundQuery {
  sql: string;
  bind: (string | number)[];
}

/**
 * Half-open range [prefix, next) over the unique ref index: matches every ref
 * starting with `prefix`, which LIKE cannot do through the index.
 */
export function refPrefixRange(prefix: string): [string, string] {
  const last = prefix.charCodeAt(prefix.length - 1);
  return [prefix, prefix.slice(0, -1) + String.fromCharCode(last + 1)];
}

/** Every association with its current summit counts. */
export function associationSummariesQuery(today: string): BoundQuery {
  return {
    sql: `
      SELECT substr(ref, 1, instr(ref, '/') - 1) AS code,
        MAX(association) AS name,
        COUNT(DISTINCT substr(ref, 1, instr(ref, '-') - 1)) AS regions,
        COUNT(*) AS summits,
        SUM(activations > 0) AS activated
      FROM summits
      WHERE ${CURRENT}
      GROUP BY code
      ORDER BY code`,
    bind: [today],
  };
}

/** The regions of one association (code such as "W6"), with current summit counts. */
export function regionSummariesQuery(associationCode: string, today: string): BoundQuery {
  const [from, to] = refPrefixRange(`${associationCode}/`);
  return {
    sql: `
      SELECT substr(ref, 1, instr(ref, '-') - 1) AS code,
        MAX(region) AS name,
        MAX(association) AS association,
        COUNT(*) AS summits,
        SUM(activations > 0) AS activated,
        MIN(altitude) AS minAltitude,
        MAX(altitude) AS maxAltitude,
        MIN(points) AS minPoints,
        MAX(points) AS maxPoints
      FROM summits
      WHERE ref >= ? AND ref < ? AND ${CURRENT}
      GROUP BY code
      ORDER BY code`,
    bind: [from, to, today],
  };
}

/** The current summits of one region (code such as "W6/CT"), in ref order. */
export function regionSummitsQuery(regionCode: string, today: string): BoundQuery {
  const [from, to] = refPrefixRange(`${regionCode}-`);
  return {
    sql: `
      SELECT ${SUMMIT_COLUMNS}
      FROM summits
      WHERE ref >= ? AND ref < ? AND ${CURRENT}
      ORDER BY ref`,
    bind: [from, to, today],
  };
}

/**
 * How far a renumbered summit may have moved and still count as the same peak.
 * Re-surveys shift coordinates by a few hundred metres (W6/CT-035 -> W6/CT-274
 * moved ~400 m); distinct summits are kept well apart by the prominence rule.
 */
export const SUCCESSOR_RADIUS_KM = 1;

/**
 * Current summits inside the bounding box of a radius (a superset of the
 * circle; callers filter by exact distance).
 */
export function currentSummitsNearQuery(
  lat: number,
  lon: number,
  radiusKm: number,
  today: string,
): BoundQuery {
  const { minLat, maxLat, minLon, maxLon } = boundingBox(lat, lon, radiusKm);
  return {
    sql: `
      SELECT ${SUMMIT_COLUMNS}
      FROM summits
      WHERE id IN (
        SELECT id FROM summits_idx
        WHERE minLat <= ? AND maxLat >= ? AND minLon <= ? AND maxLon >= ?
      )
        AND ${CURRENT}`,
    bind: [maxLat, minLat, maxLon, minLon, today],
  };
}
