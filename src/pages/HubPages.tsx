/**
 * Hub pages: every association, one association's regions, one region's
 * summits. They give each summit page a crawlable path from the home page and
 * answer "SOTA summits in <region>" searches directly.
 *
 * scripts/prerender-pages.ts writes the same content as static HTML; titles,
 * URLs and structured data come from utils/seo so the two cannot drift.
 */

import { type ReactNode, useEffect, useState } from "react";
import { Helmet } from "react-helmet-async";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router-dom";
import { Footer } from "../components/Footer";
import { Header } from "../components/Header";
import { RouteFallback } from "../components/RouteFallback";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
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
  type RegionSummary,
  regionCodeFromSlug,
  regionCrumbs,
  regionDescription,
  regionPath,
  regionTitle,
  summarizeAssociation,
  summarizeRegion,
  todayIso,
} from "../utils/seo";
import { type SotaSummit, sotaDatabase } from "../utils/sotaDatabase";
import { summitPath } from "../utils/summit";

/** Result of `load` for the current `key`; undefined while it is loading. */
function useLoaded<T>(key: string, load: () => Promise<T>): T | null | undefined {
  const [state, setState] = useState<{ key: string; data: T | null } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` identifies what `load` fetches
  useEffect(() => {
    let cancelled = false;
    load().then(
      (data) => {
        if (!cancelled) setState({ key, data });
      },
      (error) => {
        console.error("Failed to load hub data:", error);
        if (!cancelled) setState({ key, data: null });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [key]);

  return state?.key === key ? state.data : undefined;
}

interface Column<T> {
  header: string;
  cell: (row: T) => ReactNode;
  numeric?: boolean;
}

function HubTable<T>({
  rows,
  columns,
  rowKey,
}: {
  rows: T[];
  columns: Column<T>[];
  rowKey: (row: T) => string;
}) {
  return (
    <table className="w-full text-sm font-mono-data">
      <thead>
        <tr className="text-left text-teal-400/70 text-xs border-b border-teal-500/20">
          {columns.map((column) => (
            <th key={column.header} className={column.numeric ? "p-2 text-right" : "p-2"}>
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)} className="border-b border-teal-500/10 hover:bg-teal-500/5">
            {columns.map((column) => (
              <td
                key={column.header}
                className={column.numeric ? "p-2 text-right text-gray-300" : "p-2 text-gray-200"}
              >
                {column.cell(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const LINK_CLASS = "text-amber-400 hover:text-amber-300 transition-colors";

interface HubLayoutProps {
  title: string;
  description: string;
  path: string;
  crumbs: Crumb[];
  heading: string;
  intro: string;
  children: ReactNode;
}

function HubLayout({ title, description, path, crumbs, heading, intro, children }: HubLayoutProps) {
  const { t } = useTranslation();
  const isOnline = useOnlineStatus();

  return (
    <>
      <Helmet>
        <title>{title}</title>
        <meta name="description" content={description} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={description} />
        <link rel="canonical" href={absoluteUrl(path)} />
        <script type="application/ld+json">
          {JSON.stringify(breadcrumbStructuredData(crumbs))}
        </script>
      </Helmet>

      <div className="min-h-screen p-3 sm:p-4 md:p-5 relative z-10">
        <div className="mx-auto max-w-6xl">
          <Header isOnline={isOnline} />
          <main className="space-y-4">
            <nav aria-label={t("hubs.breadcrumb")} className="text-xs font-mono-data">
              {crumbs.map((crumb, index) => (
                <span key={crumb.path}>
                  {index > 0 && <span className="text-teal-500/50"> / </span>}
                  {index === crumbs.length - 1 ? (
                    <span aria-current="page" className="text-gray-300">
                      {crumb.name}
                    </span>
                  ) : (
                    <Link to={crumb.path} className="text-teal-300 hover:text-amber-300">
                      {crumb.name}
                    </Link>
                  )}
                </span>
              ))}
            </nav>
            <section className="card-technical rounded-none p-4 border-l-4 border-l-amber-500">
              <h1 className="font-display text-2xl sm:text-3xl text-amber-400 tracking-wider">
                {heading}
              </h1>
              <p className="text-sm text-gray-300 mt-2">{intro}</p>
            </section>
            <div className="card-technical rounded-none p-2 overflow-x-auto">{children}</div>
          </main>
          <Footer isOnline={isOnline} />
        </div>
      </div>
    </>
  );
}

function HubNotFound({ code }: { code: string }) {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen p-4 sm:p-6 md:p-8">
      <Helmet>
        <meta name="robots" content="noindex" />
      </Helmet>
      <div className="mx-auto max-w-4xl card-technical rounded p-8 text-center">
        <p className="text-gray-300 mb-6">{t("hubs.notFound", { code })}</p>
        <Link to={ASSOCIATIONS_PATH} className="btn-primary inline-flex items-center">
          {t("hubs.browseByAssociation")}
        </Link>
      </div>
    </div>
  );
}

export function AssociationsPage() {
  const { t } = useTranslation();
  const associations = useLoaded("all", () => sotaDatabase.getAssociationSummaries(todayIso()));

  if (associations === undefined) return <RouteFallback />;
  if (!associations?.length) return <HubNotFound code="SOTA" />;

  const summits = associations.reduce((sum, a) => sum + a.summits, 0);
  return (
    <HubLayout
      title={associationsTitle(associations.length)}
      description={associationsDescription(associations)}
      path={ASSOCIATIONS_PATH}
      crumbs={[ASSOCIATIONS_CRUMB]}
      heading={t("hubs.associationsHeading")}
      intro={t("hubs.associationsIntro", { summits, count: associations.length })}
    >
      <HubTable<AssociationSummary>
        rows={associations}
        rowKey={(a) => a.code}
        columns={[
          {
            header: t("hubs.code"),
            cell: (a) => (
              <Link to={associationPath(a.code)} className={LINK_CLASS}>
                {a.code}
              </Link>
            ),
          },
          { header: t("hubs.name"), cell: (a) => a.name },
          { header: t("hubs.regions"), cell: (a) => a.regions, numeric: true },
          { header: t("hubs.summits"), cell: (a) => a.summits, numeric: true },
          { header: t("hubs.activated"), cell: (a) => a.activated, numeric: true },
        ]}
      />
    </HubLayout>
  );
}

export function AssociationPage() {
  const { t } = useTranslation();
  const code = (useParams().code ?? "").toUpperCase();
  const regions = useLoaded(code, () => sotaDatabase.getRegionSummaries(code, todayIso()));

  if (regions === undefined) return <RouteFallback />;
  if (!regions?.length) return <HubNotFound code={code} />;

  const association = summarizeAssociation(code, regions);
  return (
    <HubLayout
      title={associationTitle(association)}
      description={associationDescription(association)}
      path={associationPath(code)}
      crumbs={associationCrumbs(association)}
      heading={`${code} ${association.name}`}
      intro={t("hubs.associationIntro", {
        ...association,
        unactivated: association.summits - association.activated,
      })}
    >
      <HubTable<RegionSummary>
        rows={regions}
        rowKey={(r) => r.code}
        columns={[
          {
            header: t("hubs.code"),
            cell: (r) => (
              <Link to={regionPath(r.code)} className={LINK_CLASS}>
                {r.code}
              </Link>
            ),
          },
          { header: t("hubs.name"), cell: (r) => r.name },
          { header: t("hubs.summits"), cell: (r) => r.summits, numeric: true },
          { header: t("hubs.activated"), cell: (r) => r.activated, numeric: true },
          {
            header: t("hubs.altitude"),
            cell: (r) => `${r.minAltitude}-${r.maxAltitude} m`,
            numeric: true,
          },
          { header: t("hubs.points"), cell: (r) => `${r.minPoints}-${r.maxPoints}`, numeric: true },
        ]}
      />
    </HubLayout>
  );
}

export function RegionPage() {
  const { t } = useTranslation();
  const slug = useParams().code ?? "";
  const code = regionCodeFromSlug(slug);
  const summits = useLoaded(slug, async () =>
    code ? sotaDatabase.getRegionSummits(code, todayIso()) : [],
  );

  if (summits === undefined) return <RouteFallback />;
  if (!code || !summits?.length) return <HubNotFound code={code ?? slug.toUpperCase()} />;

  const region = summarizeRegion(code, summits);
  return (
    <HubLayout
      title={regionTitle(region)}
      description={regionDescription(region)}
      path={regionPath(code)}
      crumbs={regionCrumbs(region)}
      heading={`${code} ${region.name}`}
      intro={t("hubs.regionIntro", { ...region, unactivated: region.summits - region.activated })}
    >
      <HubTable<SotaSummit>
        rows={summits}
        rowKey={(s) => s.ref}
        columns={[
          {
            header: t("table.ref"),
            cell: (s) => (
              <Link to={summitPath(s.ref)} className={LINK_CLASS}>
                {s.ref}
              </Link>
            ),
          },
          { header: t("table.name"), cell: (s) => s.name },
          { header: t("hubs.altitude"), cell: (s) => `${s.altitude} m`, numeric: true },
          { header: t("hubs.points"), cell: (s) => s.points, numeric: true },
          { header: t("hubs.activations"), cell: (s) => s.activations, numeric: true },
        ]}
      />
    </HubLayout>
  );
}
