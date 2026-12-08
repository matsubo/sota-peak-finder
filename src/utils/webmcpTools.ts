/**
 * WebMCP tools: the app's summit data and navigation, exposed to in-browser AI
 * agents through document.modelContext.
 *
 * Every tool validates its own input: the browser hands over whatever the agent
 * sent, and the JSON Schemas below only describe what the agent should send.
 */

import type { BookmarkStatus, BookmarkStore } from "../contexts/BookmarkContext";
import { fetchSummitActivations } from "./api";
import { bearingToCardinal, calculateBearing } from "./coordinate";
import { logger } from "./logger";
import { absoluteUrl, associationPath, isRetired, regionPath, todayIso } from "./seo";
import { type SotaSummit, sotaDatabase } from "./sotaDatabase";
import { summitPath, summitRefFromSlug } from "./summit";
import { fetchWeatherForecast, wmoCodeToCondition } from "./weather";

/** Where the tools read summit data, the device location and the date. */
export interface DataSources {
  db: Pick<
    typeof sotaDatabase,
    | "searchSummits"
    | "findCurrentNearby"
    | "findByRef"
    | "findSuccessor"
    | "getAssociationSummaries"
    | "getRegionSummaries"
  >;
  fetchActivations: typeof fetchSummitActivations;
  fetchWeather: typeof fetchWeatherForecast;
  currentPosition: () => Promise<{ lat: number; lon: number }>;
  today: () => string;
}

/** The live app state the tools act on, supplied by the React tree. */
export interface AppBindings {
  navigate: (path: string) => void;
  bookmarks: () => BookmarkStore;
  setBookmark: (ref: string, status: BookmarkStatus | null) => void;
}

type Input = Record<string, unknown>;

const MAX_RESULTS = 50;
const MAX_RADIUS_KM = 500;
const SORT_COLUMNS = ["name", "altitude", "points", "activations", "ref"] as const;
const SORT_ORDERS = ["asc", "desc"] as const;
const BOOKMARK_STATUSES = ["want_to_go", "activated", "none"] as const;
const PAGES = [
  "home",
  "nearby",
  "summits",
  "bookmarks",
  "associations",
  "help",
  "summit",
  "association",
  "region",
] as const;
const STATIC_PAGE_PATHS: Partial<Record<(typeof PAGES)[number], string>> = {
  home: "/",
  nearby: "/nearby",
  summits: "/summits",
  bookmarks: "/bookmarks",
  associations: "/associations",
  help: "/help",
};

const ASSOCIATION_CODE = /^[A-Z0-9]+$/;
const ASSOCIATION_OR_REGION_CODE = /^[A-Z0-9]+(\/[A-Z0-9]+)?$/;
const REGION_CODE = /^[A-Z0-9]+\/[A-Z0-9]+$/;
const SUMMIT_REF = /^[A-Z0-9]+\/[A-Z0-9]+-\d+$/;

function optionalNumber(input: Input, key: string, min = -Infinity, max = Infinity) {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new TypeError(`${key} must be a number between ${min} and ${max}`);
  }
  return value;
}

/** A positive integer, defaulted when absent and capped rather than rejected. */
function count(input: Input, key: string, fallback: number, max: number) {
  const value = optionalNumber(input, key, 0) ?? fallback;
  return Math.min(Math.floor(value), max);
}

function optionalChoice<T extends string>(input: Input, key: string, choices: readonly T[]) {
  const value = input[key];
  if (value === undefined || value === null) return undefined;
  if (!choices.includes(value as T)) {
    throw new TypeError(`${key} must be one of ${choices.join(", ")}`);
  }
  return value as T;
}

function requiredChoice<T extends string>(input: Input, key: string, choices: readonly T[]) {
  const value = optionalChoice(input, key, choices);
  if (value === undefined) throw new TypeError(`${key} is required`);
  return value;
}

function optionalCode(input: Input, key: string, pattern: RegExp, example: string) {
  const value = input[key];
  if (value === undefined || value === null || value === "") return undefined;
  const code = typeof value === "string" ? value.trim().toUpperCase() : "";
  if (!pattern.test(code)) throw new TypeError(`${key} must look like ${example}`);
  return code;
}

function requiredCode(input: Input, key: string, pattern: RegExp, example: string) {
  const code = optionalCode(input, key, pattern, example);
  if (code === undefined) throw new TypeError(`${key} is required, e.g. ${example}`);
  return code;
}

function summitRef(input: Input, key = "ref"): string {
  const value = input[key];
  const ref = typeof value === "string" ? summitRefFromSlug(value) : "";
  if (!SUMMIT_REF.test(ref)) {
    throw new TypeError(`${key} must be a SOTA summit reference such as JA/NS-001`);
  }
  return ref;
}

function summitOut(summit: SotaSummit) {
  return {
    ref: summit.ref,
    name: summit.name,
    altitudeM: summit.altitude,
    points: summit.points,
    bonusPoints: summit.bonus,
    activations: summit.activations,
    association: summit.association,
    region: summit.region,
    latitude: summit.lat,
    longitude: summit.lon,
    url: absoluteUrl(summitPath(summit.ref)),
  };
}

const READ_ONLY = { readOnlyHint: true } as const;

const REF_PROPERTY = {
  type: "string",
  description: "SOTA summit reference, e.g. JA/NS-001 (a URL slug like ja-ns-001 also works).",
} as const;

export function createWebMcpTools(
  app: AppBindings,
  data: DataSources = browserDataSources,
): WebMCP.ModelContextTool[] {
  async function requireSummit(ref: string): Promise<SotaSummit> {
    const summit = await data.db.findByRef(ref);
    if (!summit) throw new Error(`No SOTA summit with reference ${ref}`);
    return summit;
  }

  return [
    {
      name: "search_summits",
      title: "Search SOTA summits",
      description:
        "Search the worldwide SOTA summit list (current summits only) by name or reference text, association or region code, altitude, points and activation count. Paginated.",
      inputSchema: {
        type: "object",
        properties: {
          text: { type: "string", description: "Matches anywhere in the summit name or ref." },
          code: {
            type: "string",
            description: "Association (e.g. JA, W6) or region (e.g. JA/NS, W6/CT) code.",
          },
          min_altitude: { type: "number", description: "Metres." },
          max_altitude: { type: "number", description: "Metres." },
          min_points: { type: "number" },
          max_points: { type: "number" },
          unactivated_only: { type: "boolean", description: "Only never-activated summits." },
          sort_by: { type: "string", enum: SORT_COLUMNS },
          sort_order: { type: "string", enum: SORT_ORDERS },
          limit: { type: "integer", minimum: 1, maximum: MAX_RESULTS, default: 20 },
          offset: { type: "integer", minimum: 0, default: 0 },
        },
      },
      annotations: READ_ONLY,
      async execute(input) {
        const code = optionalCode(input, "code", ASSOCIATION_OR_REGION_CODE, "JA or JA/NS");
        const text = input.text;
        const { summits, total } = await data.db.searchSummits({
          searchText: typeof text === "string" ? text : undefined,
          refPrefix: code && (code.includes("/") ? `${code}-` : `${code}/`),
          currentOn: data.today(),
          minAltitude: optionalNumber(input, "min_altitude"),
          maxAltitude: optionalNumber(input, "max_altitude"),
          minPoints: optionalNumber(input, "min_points"),
          maxPoints: optionalNumber(input, "max_points"),
          maxActivations: input.unactivated_only === true ? 0 : undefined,
          sortBy: optionalChoice(input, "sort_by", SORT_COLUMNS),
          sortOrder: optionalChoice(input, "sort_order", SORT_ORDERS),
          limit: count(input, "limit", 20, MAX_RESULTS),
          offset: count(input, "offset", 0, Number.MAX_SAFE_INTEGER),
        });
        return { total, summits: summits.map(summitOut) };
      },
    },
    {
      name: "find_nearby_summits",
      title: "Find nearby SOTA summits",
      description:
        "Find the SOTA summits nearest to a point, with distance and compass direction. Without coordinates, uses the device location (the browser may ask the user for permission).",
      inputSchema: {
        type: "object",
        properties: {
          latitude: { type: "number", minimum: -90, maximum: 90 },
          longitude: { type: "number", minimum: -180, maximum: 180 },
          radius_km: { type: "number", minimum: 1, maximum: MAX_RADIUS_KM, default: 50 },
          limit: { type: "integer", minimum: 1, maximum: MAX_RESULTS, default: 10 },
        },
      },
      annotations: READ_ONLY,
      async execute(input) {
        const latitude = optionalNumber(input, "latitude", -90, 90);
        const longitude = optionalNumber(input, "longitude", -180, 180);
        if ((latitude === undefined) !== (longitude === undefined)) {
          throw new TypeError(
            latitude === undefined
              ? "latitude is required with longitude"
              : "longitude is required with latitude",
          );
        }
        const radiusKm = optionalNumber(input, "radius_km", 1, MAX_RADIUS_KM) ?? 50;
        const limit = count(input, "limit", 10, MAX_RESULTS);

        const origin =
          latitude !== undefined && longitude !== undefined
            ? { lat: latitude, lon: longitude, source: "input" as const }
            : { ...(await data.currentPosition()), source: "device" as const };

        const summits = await data.db.findCurrentNearby(
          origin.lat,
          origin.lon,
          radiusKm,
          limit,
          data.today(),
        );
        return {
          origin: { latitude: origin.lat, longitude: origin.lon, source: origin.source },
          summits: summits.map((summit) => {
            const bearing = calculateBearing(origin.lat, origin.lon, summit.lat, summit.lon);
            return {
              ...summitOut(summit),
              distanceKm: Math.round(summit.distance * 100) / 100,
              bearingDeg: Math.round(bearing),
              direction: bearingToCardinal(bearing),
            };
          }),
        };
      },
    },
    {
      name: "get_summit",
      title: "Get SOTA summit details",
      description:
        "Details of one SOTA summit by reference, including whether it is retired and, if so, the summit that replaced it.",
      inputSchema: {
        type: "object",
        properties: { ref: REF_PROPERTY },
        required: ["ref"],
      },
      annotations: READ_ONLY,
      async execute(input) {
        const summit = await requireSummit(summitRef(input));
        const today = data.today();
        const retired = isRetired(summit, today);
        const successor = retired ? await data.db.findSuccessor(summit, today) : null;
        return {
          ...summitOut(summit),
          validFrom: summit.validFrom ?? null,
          validTo: summit.validTo ?? null,
          retired,
          successor: successor && summitOut(successor),
        };
      },
    },
    {
      name: "get_summit_activations",
      title: "Recent activations of a summit",
      description:
        "Most recent activations of a SOTA summit from the SOTA database: date, activator callsign and QSO count.",
      inputSchema: {
        type: "object",
        properties: {
          ref: REF_PROPERTY,
          limit: { type: "integer", minimum: 1, maximum: MAX_RESULTS, default: 10 },
        },
        required: ["ref"],
      },
      // Callsigns are free text entered by third parties.
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input) {
        const ref = summitRef(input);
        const activations = await data.fetchActivations(
          ref,
          count(input, "limit", 10, MAX_RESULTS),
        );
        return {
          ref,
          activations: activations.map((activation) => ({
            date: activation.activationDate,
            callsign: activation.ownCallsign,
            qsos: activation.qsos,
            activatorUserId: activation.userId,
          })),
        };
      },
    },
    {
      name: "get_summit_weather",
      title: "Summit weather forecast",
      description:
        "7-day weather forecast at a SOTA summit, adjusted to its altitude. Temperatures in °C, precipitation in mm, wind in km/h.",
      inputSchema: {
        type: "object",
        properties: { ref: REF_PROPERTY },
        required: ["ref"],
      },
      annotations: READ_ONLY,
      async execute(input) {
        const summit = await requireSummit(summitRef(input));
        const forecast = await data.fetchWeather(summit.lat, summit.lon, summit.altitude);
        return {
          ref: summit.ref,
          elevationM: forecast.elevation,
          days: forecast.days.map((day) => ({
            date: day.date,
            condition: wmoCodeToCondition(day.weatherCode),
            tempMaxC: day.tempMax,
            tempMinC: day.tempMin,
            precipitationMm: day.precipitationSum,
            windSpeedMaxKmh: day.windSpeedMax,
            windGustsMaxKmh: day.windGustsMax,
          })),
        };
      },
    },
    {
      name: "list_associations",
      title: "List SOTA associations",
      description:
        "Every SOTA association (country or area) with its code, region count, current summit count and how many have been activated.",
      inputSchema: { type: "object", properties: {} },
      annotations: READ_ONLY,
      async execute() {
        return { associations: await data.db.getAssociationSummaries(data.today()) };
      },
    },
    {
      name: "list_regions",
      title: "List regions of an association",
      description:
        "The regions of one SOTA association with summit counts and altitude and point ranges.",
      inputSchema: {
        type: "object",
        properties: {
          association_code: { type: "string", description: "e.g. JA, W6, G." },
        },
        required: ["association_code"],
      },
      annotations: READ_ONLY,
      async execute(input) {
        const code = requiredCode(input, "association_code", ASSOCIATION_CODE, "JA");
        const regions = await data.db.getRegionSummaries(code, data.today());
        if (regions.length === 0) throw new Error(`No SOTA association with code ${code}`);
        return { association: code, regions };
      },
    },
    {
      name: "list_bookmarks",
      title: "List bookmarked summits",
      description:
        "Summits the user bookmarked in this browser, as want_to_go or activated, newest first.",
      inputSchema: { type: "object", properties: {} },
      annotations: READ_ONLY,
      async execute() {
        const bookmarks = Object.entries(app.bookmarks())
          .map(([ref, { status, savedAt }]) => ({
            ref,
            status,
            savedAt,
            url: absoluteUrl(summitPath(ref)),
          }))
          .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
        return { bookmarks };
      },
    },
    {
      name: "set_bookmark",
      title: "Bookmark a summit",
      description:
        "Mark a summit as want_to_go or activated in the user's bookmarks, or remove it with none. Stored in this browser only.",
      inputSchema: {
        type: "object",
        properties: {
          ref: REF_PROPERTY,
          status: { type: "string", enum: BOOKMARK_STATUSES },
        },
        required: ["ref", "status"],
      },
      annotations: { readOnlyHint: false },
      async execute(input) {
        const status = requiredChoice(input, "status", BOOKMARK_STATUSES);
        const summit = await requireSummit(summitRef(input));
        app.setBookmark(summit.ref, status === "none" ? null : status);
        return { ref: summit.ref, status };
      },
    },
    {
      name: "open_page",
      title: "Open a page",
      description:
        "Show a page of SOTA Peak Finder to the user. summit, association and region pages need a code: a summit ref (JA/NS-001), an association code (JA) or a region code (JA/NS).",
      inputSchema: {
        type: "object",
        properties: {
          page: { type: "string", enum: PAGES },
          code: { type: "string" },
        },
        required: ["page"],
      },
      annotations: { readOnlyHint: false },
      async execute(input) {
        const page = requiredChoice(input, "page", PAGES);
        let path = STATIC_PAGE_PATHS[page];
        if (page === "summit") {
          path = summitPath((await requireSummit(summitRef(input, "code"))).ref);
        } else if (page === "association") {
          path = associationPath(requiredCode(input, "code", ASSOCIATION_CODE, "JA"));
        } else if (page === "region") {
          path = regionPath(requiredCode(input, "code", REGION_CODE, "JA/NS"));
        }
        if (path === undefined) throw new Error(`Unknown page ${page}`);
        app.navigate(path);
        return { opened: absoluteUrl(path) };
      },
    },
  ];
}

function currentPosition(): Promise<{ lat: number; lon: number }> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocation is not available in this browser"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude }),
      (error) => reject(new Error(`Could not get the device location: ${error.message}`)),
      { timeout: 10_000, maximumAge: 60_000 },
    );
  });
}

const browserDataSources: DataSources = {
  db: sotaDatabase,
  fetchActivations: fetchSummitActivations,
  fetchWeather: fetchWeatherForecast,
  currentPosition,
  today: () => todayIso(),
};

/**
 * Register every tool, tied to `signal` so aborting it unregisters them all. A
 * tool the browser rejects (e.g. a name clash) is logged and does not stop the
 * others.
 */
export async function registerWebMcpTools(
  modelContext: WebMCP.ModelContext,
  tools: WebMCP.ModelContextTool[],
  signal: AbortSignal,
): Promise<void> {
  await Promise.all(
    tools.map((tool) =>
      modelContext.registerTool(tool, { signal }).catch((error: unknown) => {
        logger.warn(`WebMCP: ${tool.name} not registered`, error);
      }),
    ),
  );
}
