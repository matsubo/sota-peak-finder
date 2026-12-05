/**
 * Page identity shared by the React pages and the build-time prerenderer
 * (scripts/prerender-pages.ts).
 *
 * Crawlers read the prerendered HTML while users get the app, so both have to
 * agree on URLs, titles, descriptions and structured data. They agree because
 * both take them from here.
 */

import { haversineDistance } from "./coordinate";
import type { SotaSummit } from "./sotaDatabase";
import { summitPath } from "./summit";
import { SUCCESSOR_RADIUS_KM } from "./summitQuery";

export const SITE_URL = "https://matsubo.github.io/sota-peak-finder";
const SITE_NAME = "SOTA Peak Finder";

export const ASSOCIATIONS_PATH = "/associations";

export interface AssociationSummary {
  code: string;
  name: string;
  regions: number;
  summits: number;
  activated: number;
}

export interface RegionSummary {
  code: string;
  name: string;
  association: string;
  summits: number;
  activated: number;
  minAltitude: number;
  maxAltitude: number;
  minPoints: number;
  maxPoints: number;
}

export interface Crumb {
  name: string;
  path: string;
}

/** Router path (e.g. "/summit/w6-ct-274") to the public URL. */
export function absoluteUrl(path: string): string {
  return `${SITE_URL}${path}`;
}

/** Today as an ISO date, the format summit validity dates are stored in. */
export function todayIso(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Whether the summit's validity period ended before `today` (ISO date). */
export function isRetired(summit: Pick<SotaSummit, "validTo">, today: string): boolean {
  return !!summit.validTo && summit.validTo < today;
}

/** "W6/CT-274" -> "W6" */
export function associationCodeOf(ref: string): string {
  return ref.slice(0, ref.indexOf("/"));
}

/** "W6/CT-274" -> "W6/CT" */
export function regionCodeOf(ref: string): string {
  return ref.slice(0, ref.lastIndexOf("-"));
}

export function associationPath(code: string): string {
  return `/association/${code.toLowerCase()}`;
}

export function regionPath(code: string): string {
  return `/region/${code.toLowerCase().replace("/", "-")}`;
}

/**
 * "w6-ct" -> "W6/CT". Association codes never contain "-", so the first one
 * separates association from region.
 */
export function regionCodeFromSlug(slug: string): string | null {
  const dash = slug.indexOf("-");
  if (dash <= 0 || dash === slug.length - 1) return null;
  return `${slug.slice(0, dash)}/${slug.slice(dash + 1)}`.toUpperCase();
}

/** Some associations name summits by spot height only ("9006"); the ref says more. */
function isBareNumber(name: string): boolean {
  return /^\d+$/.test(name.trim());
}

export function summitTitle(summit: SotaSummit, retired: boolean): string {
  const head = isBareNumber(summit.name)
    ? `${summit.ref} - ${summit.altitude} m SOTA summit, ${summit.region}`
    : `${summit.name} (${summit.ref}) - ${summit.altitude} m, ${summit.points}-pt SOTA summit`;
  return `${head}${retired ? " (retired)" : ""} | ${SITE_NAME}`;
}

export function summitDescription(summit: SotaSummit, retired: boolean): string {
  const name = isBareNumber(summit.name) ? summit.ref : `${summit.name} (${summit.ref})`;
  if (retired) {
    return `${name} was a SOTA summit in ${summit.region}, ${summit.association} until ${summit.validTo}, activated ${summit.activations} times before it was retired.`;
  }
  const bonus = summit.bonus ? ` plus a ${summit.bonus}-point seasonal bonus` : "";
  const activity =
    summit.activations > 0 ? `activated ${summit.activations} times` : "never activated";
  return `${name} is a SOTA summit of ${summit.altitude} m in ${summit.region}, ${summit.association}, worth ${summit.points} points${bonus} and ${activity}. Location, grid locator, weather and activation zone.`;
}

/** Totals for one region, from its current summits (non-empty). */
export function summarizeRegion(code: string, summits: SotaSummit[]): RegionSummary {
  const altitudes = summits.map((s) => s.altitude);
  const points = summits.map((s) => s.points);
  return {
    code,
    name: summits[0].region,
    association: summits[0].association,
    summits: summits.length,
    activated: summits.filter((s) => s.activations > 0).length,
    minAltitude: Math.min(...altitudes),
    maxAltitude: Math.max(...altitudes),
    minPoints: Math.min(...points),
    maxPoints: Math.max(...points),
  };
}

/** Totals for one association, from its regions (non-empty). */
export function summarizeAssociation(code: string, regions: RegionSummary[]): AssociationSummary {
  return {
    code,
    name: regions[0].association,
    regions: regions.length,
    summits: regions.reduce((sum, r) => sum + r.summits, 0),
    activated: regions.reduce((sum, r) => sum + r.activated, 0),
  };
}

export function regionTitle(region: RegionSummary): string {
  return `${region.code} ${region.name} SOTA summits - ${region.summits} summits | ${SITE_NAME}`;
}

export function regionDescription(region: RegionSummary): string {
  return `All ${region.summits} SOTA summits in ${region.name} (${region.code}), ${region.association}: ${region.activated} activated, ${region.summits - region.activated} never activated. ${region.minAltitude}-${region.maxAltitude} m, ${region.minPoints}-${region.maxPoints} points.`;
}

export function associationTitle(association: AssociationSummary): string {
  return `${association.code} ${association.name} SOTA summits - ${association.regions} regions | ${SITE_NAME}`;
}

export function associationDescription(association: AssociationSummary): string {
  return `SOTA summits of ${association.name} (${association.code}) by region: ${association.summits} summits in ${association.regions} regions, ${association.activated} activated and ${association.summits - association.activated} awaiting a first activation.`;
}

export function associationsTitle(count: number): string {
  return `SOTA associations - all ${count} countries and areas | ${SITE_NAME}`;
}

export function associationsDescription(associations: AssociationSummary[]): string {
  const summits = associations.reduce((sum, a) => sum + a.summits, 0);
  return `Browse ${summits} current SOTA summits by association and region: all ${associations.length} Summits On The Air associations with summit and activation counts.`;
}

/**
 * The current summit that replaced a retired one: the nearest within
 * SUCCESSOR_RADIUS_KM, or null when the peak left the programme entirely.
 */
export function nearestSuccessor(retired: SotaSummit, candidates: SotaSummit[]): SotaSummit | null {
  let best: SotaSummit | null = null;
  let bestDistance = SUCCESSOR_RADIUS_KM * 1000;
  for (const candidate of candidates) {
    if (candidate.ref === retired.ref) continue;
    const distance = haversineDistance(retired.lat, retired.lon, candidate.lat, candidate.lon);
    if (distance <= bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

export const ASSOCIATIONS_CRUMB: Crumb = { name: "SOTA associations", path: ASSOCIATIONS_PATH };

function associationCrumb(code: string, name: string): Crumb {
  return { name: `${code} ${name}`, path: associationPath(code) };
}

export function associationCrumbs(association: AssociationSummary): Crumb[] {
  return [ASSOCIATIONS_CRUMB, associationCrumb(association.code, association.name)];
}

export function regionCrumbs(region: RegionSummary): Crumb[] {
  return [
    ASSOCIATIONS_CRUMB,
    associationCrumb(associationCodeOf(region.code), region.association),
    { name: `${region.code} ${region.name}`, path: regionPath(region.code) },
  ];
}

export function summitCrumbs(summit: SotaSummit): Crumb[] {
  const regionCode = regionCodeOf(summit.ref);
  return [
    ASSOCIATIONS_CRUMB,
    associationCrumb(associationCodeOf(summit.ref), summit.association),
    { name: `${regionCode} ${summit.region}`, path: regionPath(regionCode) },
    { name: summit.ref, path: summitPath(summit.ref) },
  ];
}

export function breadcrumbStructuredData(crumbs: Crumb[]): object {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: crumbs.map((crumb, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: crumb.name,
      item: absoluteUrl(crumb.path),
    })),
  };
}

export function mountainStructuredData(summit: SotaSummit, gridLocator: string): object {
  return {
    "@context": "https://schema.org",
    "@type": "Mountain",
    name: summit.name,
    identifier: summit.ref,
    url: absoluteUrl(summitPath(summit.ref)),
    geo: {
      "@type": "GeoCoordinates",
      latitude: summit.lat,
      longitude: summit.lon,
      elevation: summit.altitude,
    },
    address: {
      "@type": "PostalAddress",
      addressRegion: summit.region,
      addressCountry: summit.association,
    },
    additionalProperty: [
      { "@type": "PropertyValue", name: "SOTA Points", value: summit.points },
      { "@type": "PropertyValue", name: "Total Activations", value: summit.activations },
      { "@type": "PropertyValue", name: "Grid Locator", value: gridLocator },
      { "@type": "PropertyValue", name: "SOTA Association", value: summit.association },
      { "@type": "PropertyValue", name: "SOTA Region", value: summit.region },
    ],
  };
}
