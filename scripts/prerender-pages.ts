/**
 * Writes crawlable static HTML for the pages search engines should index, plus
 * the sitemaps that list them. Runs after `vite build`, against dist/.
 *
 * Why it exists: GitHub Pages answers unknown paths with 404.html, which
 * redirects into the SPA with an HTTP 404 status, and the app shell carries no
 * content or links until JavaScript has loaded the database. Search Console
 * showed Google knew the home page and nothing else.
 *
 * dist/summit/<slug>.html is served with 200 at /summit/<slug> (GitHub Pages
 * resolves extensionless paths to .html; a directory index would 301 to a
 * trailing slash instead). Each file is the app shell with its own title,
 * canonical, structured data and content; the app boots on top and replaces
 * the content. Titles, URLs and structured data come from src/utils/seo.ts,
 * shared with the React pages so the two cannot drift.
 *
 * Which pages: hubs for every association and region, and a page for every
 * summit that is current and has been activated. Never-activated summits are
 * listed on their region page, and retired ones keep the app-only route: a
 * page each would push the site past GitHub Pages' 1 GB limit.
 */

import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import en from "../src/locales/en/translation.json" with { type: "json" };
import { calculateGridLocator, haversineDistance } from "../src/utils/coordinate";
import {
  ASSOCIATIONS_CRUMB,
  ASSOCIATIONS_PATH,
  type AssociationSummary,
  absoluteUrl,
  associationCrumbs,
  associationDescription,
  associationPath,
  associationsDescription,
  associationsTitle,
  associationTitle,
  breadcrumbStructuredData,
  type Crumb,
  isRetired,
  mountainStructuredData,
  type RegionSummary,
  regionCrumbs,
  regionDescription,
  regionPath,
  regionTitle,
  SITE_URL,
  summarizeAssociation,
  summarizeRegion,
  summitCrumbs,
  summitDescription,
  summitTitle,
  todayIso,
} from "../src/utils/seo";
import type { SotaSummit } from "../src/utils/sotaDatabase";
import { summitPath, summitRefToSlug } from "../src/utils/summit";
import {
  associationSummariesQuery,
  type BoundQuery,
  currentSummitsNearQuery,
  regionSummariesQuery,
  regionSummitsQuery,
  SUMMIT_COLUMNS,
} from "../src/utils/summitQuery";

const ROOT = path.join(import.meta.dir, "..");
const DIST = path.join(ROOT, "dist");
const BASE_PATH = new URL(SITE_URL).pathname;
const NEARBY_RADIUS_KM = 50;
const NEARBY_LIMIT = 10;
const MAX_URLS_PER_SITEMAP = 50000;

interface PageMeta {
  path: string;
  title: string;
  description: string;
  structuredData: object[];
}

// ---------------------------------------------------------------- HTML helpers

function esc(value: string | number): string {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function link(pathname: string, text: string): string {
  return `<a href="${esc(BASE_PATH + pathname)}">${esc(text)}</a>`;
}

/** i18next-style {{name}} interpolation for the English strings the app uses. */
function interpolate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key]));
}

function table(headers: string[], rows: string[][]): string {
  const head = headers.map((h) => `<th>${esc(h)}</th>`).join("");
  const body = rows.map((cells) => `<tr><td>${cells.join("</td><td>")}</td></tr>`).join("");
  return `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

function breadcrumbs(crumbs: Crumb[]): string {
  const items = crumbs.map((crumb, index) =>
    index === crumbs.length - 1
      ? `<span aria-current="page">${esc(crumb.name)}</span>`
      : link(crumb.path, crumb.name),
  );
  return `<nav aria-label="Breadcrumb">${items.join(" / ")}</nav>`;
}

function heading(title: string, intro: string): string {
  return `<h1>${esc(title)}</h1><p>${esc(intro)}</p>`;
}

const SITE_HEADER = `<header><a href="${BASE_PATH}/">${esc(en.app.title)}</a> <nav>${[
  link("/nearby", en.nearbyPage.title),
  link("/summits", en.summits.browseAll),
  link(ASSOCIATIONS_PATH, en.hubs.browseByAssociation),
  link("/help", en.help.title),
].join(" | ")}</nav></header>`;

/**
 * The app shell (dist/index.html) is also what the service worker and the 404
 * redirect serve for every other route, so prerendered content must hide itself
 * when the address is not the page it was written for.
 */
const VISIBILITY_GUARD = `<script>(function(){var p=document.getElementById("prerendered");if(p&&p.getAttribute("data-path")!==location.pathname.replace(/\\/$/,""))p.hidden=true})()</script>`;

/** Replaces the text between `prefix` and the next `end` in the shell. */
function replaceBetween(html: string, prefix: string, end: string, value: string): string {
  const start = html.indexOf(prefix);
  if (start < 0) throw new Error(`App shell no longer contains ${prefix}`);
  const from = start + prefix.length;
  return html.slice(0, from) + value + html.slice(html.indexOf(end, from));
}

function renderPage(shell: string, meta: PageMeta, body: string): string {
  const url = absoluteUrl(meta.path);
  let html = replaceBetween(shell, "<title>", "</title>", esc(meta.title));
  for (const [prefix, value] of [
    ['<meta name="description" content="', meta.description],
    ['<meta property="og:url" content="', url],
    ['<meta property="og:title" content="', meta.title],
    ['<meta property="og:description" content="', meta.description],
    ['<link rel="canonical" href="', url],
  ]) {
    html = replaceBetween(html, prefix, '"', esc(value));
  }

  const structuredData = meta.structuredData
    .map(
      (data) =>
        `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, "\\u003c")}</script>`,
    )
    .join("");
  html = html.replace("</head>", `${structuredData}</head>`);

  const dataPath = (BASE_PATH + meta.path).replace(/\/$/, "");
  const content = `<div id="prerendered" data-path="${esc(dataPath)}" class="mx-auto max-w-6xl p-4 text-gray-200">${SITE_HEADER}<main>${body}</main></div>`;
  return replaceBetween(html, '<div id="root">', "</div>", content).replace(
    "</body>",
    `${VISIBILITY_GUARD}</body>`,
  );
}

function sitemap(entries: Array<{ path: string; lastmod?: string }>): string {
  const urls = entries
    .map(
      ({ path: pagePath, lastmod }) =>
        `<url><loc>${esc(absoluteUrl(pagePath))}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

// --------------------------------------------------------------------- Pages

function summitBody(
  summit: SotaSummit,
  nearby: Array<SotaSummit & { distanceKm: number }>,
  hasPage: (ref: string) => boolean,
): string {
  const facts: Array<[string, string | number]> = [
    ["Altitude", `${summit.altitude} m`],
    ["Points", summit.bonus ? `${summit.points} (+${summit.bonus} seasonal bonus)` : summit.points],
    ["Activations", summit.activations],
    ["Grid locator", calculateGridLocator(summit.lat, summit.lon)],
    ["Coordinates", `${summit.lat.toFixed(5)}, ${summit.lon.toFixed(5)}`],
    ["Valid since", summit.validFrom ?? "?"],
  ];
  const factList = facts
    .map(([label, value]) => `<dt>${label}</dt><dd>${esc(value)}</dd>`)
    .join("");

  const nearbyItems = nearby
    .map((s) => {
      const label = `${s.ref} ${s.name}`;
      return `<li>${hasPage(s.ref) ? link(summitPath(s.ref), label) : esc(label)}, ${s.altitude} m, ${s.points} pt, ${s.distanceKm.toFixed(1)} km</li>`;
    })
    .join("");
  const nearbyList = nearbyItems
    ? `<h2>${esc(en.summitPage.nearbySummits)}</h2><ul>${nearbyItems}</ul>`
    : "";

  return `${breadcrumbs(summitCrumbs(summit))}<h1>${esc(summit.name)} (${esc(summit.ref)})</h1><p>${esc(summitDescription(summit, false))}</p><dl>${factList}</dl>${nearbyList}`;
}

function main() {
  const built = readFileSync(path.join(DIST, "index.html"), "utf8");
  if (built.includes('id="prerendered"')) {
    throw new Error("dist/index.html is already prerendered; run `vite build` first");
  }
  // Tens of thousands of copies: comments and indentation alone are ~0.8 KB each.
  const shell = built.replace(/<!--[\s\S]*?-->/g, "").replace(/\n\s+/g, "\n");

  const db = new Database(path.join(ROOT, "public/data/sota.db"), { readonly: true });
  const all = <T>(query: BoundQuery) =>
    db.query<T, (string | number)[]>(query.sql).all(...query.bind);
  const buildDateRow = db
    .query<{ value: string }, []>("SELECT value FROM metadata WHERE key = 'build_date'")
    .get();
  if (!buildDateRow) throw new Error("sota.db has no build_date metadata");
  const buildDate = buildDateRow.value.slice(0, 10);
  const today = todayIso();

  let files = 0;
  let bytes = 0;
  const write = (relative: string, content: string) => {
    const file = path.join(DIST, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    files++;
    bytes += Buffer.byteLength(content);
  };

  const indexable = db
    .query<SotaSummit, []>(
      `SELECT ${SUMMIT_COLUMNS} FROM summits WHERE activations > 0 ORDER BY ref`,
    )
    .all()
    .filter((s) => !isRetired(s, today));
  const indexableRefs = new Set(indexable.map((s) => s.ref));
  const hasPage = (ref: string) => indexableRefs.has(ref);

  for (const summit of indexable) {
    const nearby = all<SotaSummit>(
      currentSummitsNearQuery(summit.lat, summit.lon, NEARBY_RADIUS_KM, today),
    )
      .filter((s) => s.ref !== summit.ref)
      .map((s) => ({
        ...s,
        distanceKm: haversineDistance(summit.lat, summit.lon, s.lat, s.lon) / 1000,
      }))
      .filter((s) => s.distanceKm <= NEARBY_RADIUS_KM)
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, NEARBY_LIMIT);

    write(
      `summit/${summitRefToSlug(summit.ref)}.html`,
      renderPage(
        shell,
        {
          path: summitPath(summit.ref),
          title: summitTitle(summit, false),
          description: summitDescription(summit, false),
          structuredData: [
            mountainStructuredData(summit, calculateGridLocator(summit.lat, summit.lon)),
            breadcrumbStructuredData(summitCrumbs(summit)),
          ],
        },
        summitBody(summit, nearby, hasPage),
      ),
    );
  }

  // Regions and associations.
  const associations = all<AssociationSummary>(associationSummariesQuery(today));
  const hubPaths: string[] = [];
  for (const association of associations) {
    const regions = all<RegionSummary>(regionSummariesQuery(association.code, today));
    for (const regionSummary of regions) {
      const regionSummits = all<SotaSummit>(regionSummitsQuery(regionSummary.code, today));
      const region = summarizeRegion(regionSummary.code, regionSummits);
      write(
        `${regionPath(region.code).slice(1)}.html`,
        renderPage(
          shell,
          {
            path: regionPath(region.code),
            title: regionTitle(region),
            description: regionDescription(region),
            structuredData: [breadcrumbStructuredData(regionCrumbs(region))],
          },
          `${breadcrumbs(regionCrumbs(region))}${heading(
            `${region.code} ${region.name}`,
            interpolate(en.hubs.regionIntro, {
              ...region,
              unactivated: region.summits - region.activated,
            }),
          )}${table(
            [en.table.ref, en.table.name, en.hubs.altitude, en.hubs.points, en.hubs.activations],
            regionSummits.map((s) => [
              hasPage(s.ref) ? link(summitPath(s.ref), s.ref) : esc(s.ref),
              esc(s.name),
              `${s.altitude} m`,
              String(s.points),
              String(s.activations),
            ]),
          )}`,
        ),
      );
      hubPaths.push(regionPath(region.code));
    }

    const summary = summarizeAssociation(association.code, regions);
    write(
      `${associationPath(summary.code).slice(1)}.html`,
      renderPage(
        shell,
        {
          path: associationPath(summary.code),
          title: associationTitle(summary),
          description: associationDescription(summary),
          structuredData: [breadcrumbStructuredData(associationCrumbs(summary))],
        },
        `${breadcrumbs(associationCrumbs(summary))}${heading(
          `${summary.code} ${summary.name}`,
          interpolate(en.hubs.associationIntro, {
            ...summary,
            unactivated: summary.summits - summary.activated,
          }),
        )}${table(
          [
            en.hubs.code,
            en.hubs.name,
            en.hubs.summits,
            en.hubs.activated,
            en.hubs.altitude,
            en.hubs.points,
          ],
          regions.map((r) => [
            link(regionPath(r.code), r.code),
            esc(r.name),
            String(r.summits),
            String(r.activated),
            `${r.minAltitude}-${r.maxAltitude} m`,
            `${r.minPoints}-${r.maxPoints}`,
          ]),
        )}`,
      ),
    );
    hubPaths.push(associationPath(summary.code));
  }

  const totalSummits = associations.reduce((sum, a) => sum + a.summits, 0);
  write(
    "associations.html",
    renderPage(
      shell,
      {
        path: ASSOCIATIONS_PATH,
        title: associationsTitle(associations.length),
        description: associationsDescription(associations),
        structuredData: [breadcrumbStructuredData([ASSOCIATIONS_CRUMB])],
      },
      `${heading(
        en.hubs.associationsHeading,
        interpolate(en.hubs.associationsIntro, {
          summits: totalSummits,
          count: associations.length,
        }),
      )}${table(
        [en.hubs.code, en.hubs.name, en.hubs.regions, en.hubs.summits, en.hubs.activated],
        associations.map((a) => [
          link(associationPath(a.code), a.code),
          esc(a.name),
          String(a.regions),
          String(a.summits),
          String(a.activated),
        ]),
      )}`,
    ),
  );

  // App pages: no data of their own, but they need a 200 and their own title.
  const appPages: Array<{ path: string; title: string; description: string; intro: string }> = [
    {
      path: "/nearby",
      title: "Nearby SOTA Summits - GPS summit finder | SOTA Peak Finder",
      description:
        "Find the SOTA summits nearest to you with your device's GPS: distance, bearing and activation zone, working offline on the summit.",
      intro: en.hero.description,
    },
    {
      path: "/summits",
      title: "Browse and filter all SOTA summits | SOTA Peak Finder",
      description: `Search ${totalSummits} current SOTA summits worldwide by country, association, region, altitude, points and activation count.`,
      intro: en.summits.subtitle,
    },
    {
      path: "/help",
      title: "Help and FAQ | SOTA Peak Finder",
      description:
        "How SOTA Peak Finder works offline, how accurate locations and summit data are, and how to fix common problems.",
      intro: en.help.title,
    },
  ];
  for (const page of appPages) {
    write(
      `${page.path.slice(1)}.html`,
      renderPage(
        shell,
        { ...page, structuredData: [] },
        heading(page.title.split(" | ")[0], page.intro),
      ),
    );
  }

  // Home: overwrites the shell last, since every page above was built from it.
  // Title and description are read back entity-escaped; renderPage escapes again.
  const decodeEntities = (value: string) =>
    value
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
  write(
    "index.html",
    renderPage(
      shell,
      {
        path: "/",
        title: decodeEntities(shell.slice(shell.indexOf("<title>") + 7, shell.indexOf("</title>"))),
        description: decodeEntities(
          /<meta name="description" content="([^"]*)"/.exec(shell)?.[1] ?? "",
        ),
        structuredData: [],
      },
      `${heading(`${en.hero.titleLead} ${en.hero.titleTail}`, en.hero.description)}<h2>${esc(en.hubs.browseByAssociation)}</h2><ul>${associations
        .map((a) => `<li>${link(associationPath(a.code), `${a.code} ${a.name}`)}</li>`)
        .join("")}</ul>`,
    ),
  );

  // Sitemaps: indexable pages only. Hubs and app pages first, summits chunked.
  const sitemapFiles = ["sitemap-pages.xml"];
  write(
    "sitemap-pages.xml",
    sitemap([
      { path: "/" },
      ...appPages.map((page) => ({ path: page.path })),
      { path: ASSOCIATIONS_PATH, lastmod: buildDate },
      ...hubPaths.map((hubPath) => ({ path: hubPath, lastmod: buildDate })),
    ]),
  );
  for (let i = 0; i < indexable.length; i += MAX_URLS_PER_SITEMAP) {
    const name = `sitemap-summits-${i / MAX_URLS_PER_SITEMAP + 1}.xml`;
    sitemapFiles.push(name);
    write(
      name,
      sitemap(
        indexable
          .slice(i, i + MAX_URLS_PER_SITEMAP)
          .map((s) => ({ path: summitPath(s.ref), lastmod: buildDate })),
      ),
    );
  }
  write(
    "sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapFiles
      .map(
        (name) =>
          `<sitemap><loc>${SITE_URL}/${name}</loc><lastmod>${buildDate}</lastmod></sitemap>`,
      )
      .join("\n")}\n</sitemapindex>\n`,
  );

  db.close();
  console.log(
    `Prerendered ${indexable.length} summit pages and ${hubPaths.length + 1} hub pages: ${files} files, ${(bytes / 1024 / 1024).toFixed(1)} MB`,
  );
}

main();
