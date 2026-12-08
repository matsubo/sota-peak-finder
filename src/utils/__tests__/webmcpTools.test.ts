import { describe, expect, it, vi } from "vitest";
import type { SotaSummit } from "../sotaDatabase";
import {
  type AppBindings,
  createWebMcpTools,
  type DataSources,
  registerWebMcpTools,
} from "../webmcpTools";

const FUJI: SotaSummit = {
  id: 1,
  ref: "JA/YN-001",
  name: "Fujisan",
  lat: 35.3606,
  lon: 138.7274,
  altitude: 3776,
  points: 10,
  activations: 42,
  bonus: null,
  association: "Japan - Honshu",
  region: "Yamanashi",
  validFrom: "2015-06-01",
  validTo: "2099-12-31",
};

const RETIRED: SotaSummit = { ...FUJI, id: 2, ref: "W6/CT-035", validTo: "2020-01-01" };
const SUCCESSOR: SotaSummit = { ...FUJI, id: 3, ref: "W6/CT-274" };

function setup(overrides: Partial<DataSources> = {}) {
  const data = {
    db: {
      searchSummits: vi.fn(async () => ({ summits: [FUJI], total: 1 })),
      findCurrentNearby: vi.fn(async () => [{ ...FUJI, distance: 12.3456 }]),
      findByRef: vi.fn(async (ref: string) =>
        ref === FUJI.ref ? FUJI : ref === RETIRED.ref ? RETIRED : null,
      ),
      findSuccessor: vi.fn(async () => SUCCESSOR),
      getAssociationSummaries: vi.fn(async () => []),
      getRegionSummaries: vi.fn(async () => []),
    },
    fetchActivations: vi.fn(async () => []),
    fetchWeather: vi.fn(),
    currentPosition: vi.fn(async () => ({ lat: 35, lon: 139 })),
    today: () => "2026-12-08",
    ...overrides,
  } satisfies DataSources;
  const app = {
    navigate: vi.fn(),
    bookmarks: vi.fn(() => ({})),
    setBookmark: vi.fn(),
  } satisfies AppBindings;
  const tools = createWebMcpTools(app, data);

  async function call(name: string, input: Record<string, unknown> = {}) {
    const tool = tools.find((t) => t.name === name);
    if (!tool) throw new Error(`no tool ${name}`);
    return tool.execute(input, { signal: new AbortController().signal });
  }

  return { data, app, tools, call };
}

describe("tool definitions", () => {
  it("are uniquely named with names WebMCP accepts", () => {
    const names = setup().tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[A-Za-z0-9_.-]{1,128}$/);
  });

  it("mark only the state-changing tools as not read-only", () => {
    const writable = setup()
      .tools.filter((t) => !t.annotations?.readOnlyHint)
      .map((t) => t.name);
    expect(writable.sort()).toEqual(["open_page", "set_bookmark"]);
  });
});

describe("search_summits", () => {
  it("maps agent parameters to database filters, current summits only", async () => {
    const { call, data } = setup();
    const result = await call("search_summits", {
      text: "fuji",
      code: "ja/yn",
      min_points: 8,
      unactivated_only: true,
      sort_by: "altitude",
      sort_order: "desc",
    });

    expect(data.db.searchSummits).toHaveBeenCalledWith({
      searchText: "fuji",
      refPrefix: "JA/YN-",
      currentOn: "2026-12-08",
      minPoints: 8,
      maxActivations: 0,
      sortBy: "altitude",
      sortOrder: "desc",
      limit: 20,
      offset: 0,
    });
    expect(result).toEqual({
      total: 1,
      summits: [
        expect.objectContaining({
          ref: "JA/YN-001",
          altitudeM: 3776,
          url: "https://matsubo.github.io/sota-peak-finder/summit/ja-yn-001",
        }),
      ],
    });
  });

  it("treats a bare association code as every region in it", async () => {
    const { call, data } = setup();
    await call("search_summits", { code: "W6" });
    expect(data.db.searchSummits).toHaveBeenCalledWith(
      expect.objectContaining({ refPrefix: "W6/" }),
    );
  });

  it("caps the page size", async () => {
    const { call, data } = setup();
    await call("search_summits", { limit: 10_000 });
    expect(data.db.searchSummits).toHaveBeenCalledWith(expect.objectContaining({ limit: 50 }));
  });

  it("rejects a malformed code instead of searching everything", async () => {
    const { call } = setup();
    await expect(call("search_summits", { code: "JA' OR 1=1" })).rejects.toThrow(/code/);
  });
});

describe("find_nearby_summits", () => {
  it("searches around the given coordinates", async () => {
    const { call, data } = setup();
    const result = await call("find_nearby_summits", {
      latitude: 35.5,
      longitude: 138.5,
      radius_km: 30,
    });

    expect(data.currentPosition).not.toHaveBeenCalled();
    expect(data.db.findCurrentNearby).toHaveBeenCalledWith(35.5, 138.5, 30, 10, "2026-12-08");
    expect(result).toMatchObject({
      origin: { latitude: 35.5, longitude: 138.5, source: "input" },
      summits: [{ ref: "JA/YN-001", distanceKm: 12.35, direction: expect.any(String) }],
    });
  });

  it("falls back to the device location when no coordinates are given", async () => {
    const { call, data } = setup();
    const result = await call("find_nearby_summits");
    expect(data.db.findCurrentNearby).toHaveBeenCalledWith(35, 139, 50, 10, "2026-12-08");
    expect(result).toMatchObject({ origin: { source: "device" } });
  });

  it("rejects a latitude without a longitude", async () => {
    const { call } = setup();
    await expect(call("find_nearby_summits", { latitude: 35 })).rejects.toThrow(/longitude/);
  });

  it("rejects coordinates off the globe", async () => {
    const { call } = setup();
    await expect(call("find_nearby_summits", { latitude: 95, longitude: 0 })).rejects.toThrow(
      /latitude/,
    );
  });
});

describe("get_summit", () => {
  it("accepts a URL slug as well as a reference", async () => {
    const { call } = setup();
    expect(await call("get_summit", { ref: "ja-yn-001" })).toMatchObject({
      ref: "JA/YN-001",
      retired: false,
      successor: null,
    });
  });

  it("names the successor of a retired summit", async () => {
    const { call } = setup();
    expect(await call("get_summit", { ref: "W6/CT-035" })).toMatchObject({
      retired: true,
      successor: { ref: "W6/CT-274" },
    });
  });

  it("fails clearly for an unknown summit", async () => {
    const { call } = setup();
    await expect(call("get_summit", { ref: "XX/YY-999" })).rejects.toThrow(/XX\/YY-999/);
  });
});

describe("get_summit_weather", () => {
  it("forecasts at the summit's coordinates and altitude", async () => {
    const fetchWeather = vi.fn(async () => ({
      elevation: 3776,
      fetchedAt: "2026-12-08T00:00:00Z",
      days: [
        {
          date: "2026-12-08",
          weatherCode: 71,
          tempMax: -5,
          tempMin: -15,
          precipitationSum: 2,
          windSpeedMax: 40,
          windGustsMax: 70,
        },
      ],
    }));
    const { call } = setup({ fetchWeather });

    const result = await call("get_summit_weather", { ref: "JA/YN-001" });

    expect(fetchWeather).toHaveBeenCalledWith(FUJI.lat, FUJI.lon, FUJI.altitude);
    expect(result).toMatchObject({
      ref: "JA/YN-001",
      days: [{ date: "2026-12-08", condition: "snow", tempMaxC: -5, windGustsMaxKmh: 70 }],
    });
  });
});

describe("set_bookmark", () => {
  it("stores a status for a known summit", async () => {
    const { call, app } = setup();
    await call("set_bookmark", { ref: "ja-yn-001", status: "want_to_go" });
    expect(app.setBookmark).toHaveBeenCalledWith("JA/YN-001", "want_to_go");
  });

  it("clears the bookmark for status none", async () => {
    const { call, app } = setup();
    await call("set_bookmark", { ref: "JA/YN-001", status: "none" });
    expect(app.setBookmark).toHaveBeenCalledWith("JA/YN-001", null);
  });

  it("refuses unknown summits and statuses", async () => {
    const { call, app } = setup();
    await expect(call("set_bookmark", { ref: "XX/YY-999", status: "activated" })).rejects.toThrow();
    await expect(call("set_bookmark", { ref: "JA/YN-001", status: "maybe" })).rejects.toThrow(
      /status/,
    );
    expect(app.setBookmark).not.toHaveBeenCalled();
  });
});

describe("open_page", () => {
  it.each([
    [{ page: "nearby" }, "/nearby"],
    [{ page: "summit", code: "JA/YN-001" }, "/summit/ja-yn-001"],
    [{ page: "association", code: "w6" }, "/association/w6"],
    [{ page: "region", code: "W6/CT" }, "/region/w6-ct"],
  ])("navigates for %o", async (input, path) => {
    const { call, app } = setup();
    await call("open_page", input);
    expect(app.navigate).toHaveBeenCalledWith(path);
  });

  it("requires a code for pages about one place", async () => {
    const { call, app } = setup();
    await expect(call("open_page", { page: "region" })).rejects.toThrow(/code/);
    expect(app.navigate).not.toHaveBeenCalled();
  });
});

describe("registerWebMcpTools", () => {
  it("registers every tool with the signal and survives a rejected one", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { tools } = setup();
    const registerTool = vi.fn(async (tool: { name: string }) => {
      if (tool.name === "get_summit") throw new DOMException("dup", "InvalidStateError");
    });
    const signal = new AbortController().signal;

    await registerWebMcpTools({ registerTool } as unknown as WebMCP.ModelContext, tools, signal);

    expect(registerTool).toHaveBeenCalledTimes(tools.length);
    expect(registerTool).toHaveBeenCalledWith(tools[0], { signal });
  });
});
