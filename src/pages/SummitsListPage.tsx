/**
 * Summits List Page
 * Browse and filter all SOTA summits worldwide
 */

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Footer } from "../components/Footer";
import { Header } from "../components/Header";
import { SummitFilters } from "../components/SummitFilters";
import { SummitTable } from "../components/SummitTable";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { useSummitFilters } from "../hooks/useSummitFilters";
import { logger } from "../utils/logger";
import { ASSOCIATIONS_PATH } from "../utils/seo";

export function SummitsListPage() {
  const { t } = useTranslation();
  const isOnline = useOnlineStatus();
  const [sotaBuildDate, setSotaBuildDate] = useState<string | null>(null);

  // Load database metadata
  useEffect(() => {
    const loadMetadata = async () => {
      try {
        const { sotaDatabase } = await import("../utils/sotaDatabase");
        await sotaDatabase.init();
        const metadata = await sotaDatabase.getMetadata();
        if (metadata.buildDate) {
          setSotaBuildDate(metadata.buildDate);
        }
      } catch (error) {
        logger.warn("Failed to load database metadata:", error);
      }
    };
    loadMetadata();
  }, []);

  const {
    filters,
    setFilters,
    resetFilters,
    summits,
    totalSummits,
    loading,
    error,
    countries,
    associations,
    regions,
    filterRanges,
  } = useSummitFilters();

  const handleAssociationClick = (association: string) => {
    setFilters({ association, region: "" });
  };

  return (
    <div className="min-h-screen p-3 sm:p-4 md:p-5 relative z-10">
      <div className="mx-auto max-w-6xl">
        <Header isOnline={isOnline} />

        {/* Main Content */}
        <main className="space-y-4">
          <div className="flex items-baseline justify-between gap-4 flex-wrap">
            <h1 className="font-display text-xl text-amber-400 tracking-wider">
              {t("summits.title")}
            </h1>
            <Link
              to={ASSOCIATIONS_PATH}
              className="text-xs font-mono-data text-teal-300 hover:text-amber-300 underline decoration-dotted"
            >
              {t("hubs.browseByAssociation")}
            </Link>
          </div>

          {/* Error Message */}
          {error && (
            <div className="card-technical p-4 border-red-500/40 bg-red-500/10">
              <p className="text-red-400 font-mono-data text-sm">❌ Error: {error.message}</p>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="mt-2 px-3 py-1 bg-black/60 border border-red-500/40 rounded hover:bg-red-500/20 transition-colors text-red-400 font-mono-data text-xs"
              >
                Retry
              </button>
            </div>
          )}

          {/* Filters */}
          <SummitFilters
            filters={filters}
            setFilters={setFilters}
            resetFilters={resetFilters}
            countries={countries}
            associations={associations}
            regions={regions}
            filterRanges={filterRanges}
          />

          {/* Results Table */}
          <SummitTable
            summits={summits}
            totalSummits={totalSummits}
            currentPage={filters.page}
            onPageChange={(page) => setFilters({ page })}
            loading={loading}
            onAssociationClick={handleAssociationClick}
          />
        </main>

        <Footer isOnline={isOnline} sotaCount={totalSummits} sotaBuildDate={sotaBuildDate} />
      </div>
    </div>
  );
}
