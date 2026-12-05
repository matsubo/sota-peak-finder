import { describe, expect, it } from "vitest";
import {
  breadcrumbStructuredData,
  isRetired,
  nearestSuccessor,
  regionCodeFromSlug,
  regionCodeOf,
  regionPath,
  summarizeRegion,
  summitCrumbs,
  summitDescription,
  summitTitle,
} from "../seo";
import type { SotaSummit } from "../sotaDatabase";
import { refPrefixRange } from "../summitQuery";

const SUMMIT: SotaSummit = {
  id: 1,
  ref: "W6/CT-274",
  name: "Saddle Peak",
  lat: 34.0783,
  lon: -118.6552,
  altitude: 863,
  points: 2,
  activations: 134,
  bonus: null,
  association: "USA - California",
  region: "Transverse Ranges",
  validFrom: "2016-05-01",
  validTo: "2099-12-31",
};

describe("summit titles", () => {
  it("leads with the name for named summits", () => {
    expect(summitTitle(SUMMIT, false)).toBe(
      "Saddle Peak (W6/CT-274) - 863 m, 2-pt SOTA summit | SOTA Peak Finder",
    );
  });

  it("leads with the reference when the name is only a spot height", () => {
    const title = summitTitle({ ...SUMMIT, ref: "KLA/VE-291", name: "9006" }, false);
    expect(title.startsWith("KLA/VE-291 - 863 m SOTA summit, Transverse Ranges")).toBe(true);
  });

  it("marks retired summits in title and description", () => {
    const retired = { ...SUMMIT, ref: "W6/CT-035", validTo: "2016-05-01" };
    expect(summitTitle(retired, true)).toContain("(retired)");
    expect(summitDescription(retired, true)).toContain("until 2016-05-01");
  });

  it("says when a current summit has never been activated", () => {
    expect(summitDescription({ ...SUMMIT, activations: 0 }, false)).toContain("never activated");
  });
});

describe("isRetired", () => {
  it("treats a summit as current through its last valid day", () => {
    expect(isRetired({ validTo: "2026-12-05" }, "2026-12-05")).toBe(false);
    expect(isRetired({ validTo: "2026-12-04" }, "2026-12-05")).toBe(true);
  });

  it("treats a missing end date as current", () => {
    expect(isRetired({ validTo: null }, "2026-12-05")).toBe(false);
  });
});

describe("region codes", () => {
  it("round-trips between code and URL slug", () => {
    expect(regionPath("W6/CT")).toBe("/region/w6-ct");
    expect(regionCodeFromSlug("w6-ct")).toBe("W6/CT");
    expect(regionCodeOf("W6/CT-274")).toBe("W6/CT");
  });

  it("rejects slugs without both halves", () => {
    expect(regionCodeFromSlug("w6")).toBeNull();
    expect(regionCodeFromSlug("w6-")).toBeNull();
    expect(regionCodeFromSlug("-ct")).toBeNull();
  });

  it("selects exactly the refs under a prefix", () => {
    const [from, to] = refPrefixRange("W6/");
    const inRange = (ref: string) => ref >= from && ref < to;
    expect(inRange("W6/CT-274")).toBe(true);
    expect(inRange("W6/ZZ-999")).toBe(true);
    expect(inRange("W60/AA-001")).toBe(false);
    expect(inRange("W7/AA-001")).toBe(false);
  });
});

describe("nearestSuccessor", () => {
  const retired = { ...SUMMIT, ref: "W6/CT-035", lat: 34.0758, lon: -118.6584 };

  it("picks the nearest current summit within a kilometre", () => {
    const far = { ...SUMMIT, ref: "W6/CT-100", lat: 34.08, lon: -118.6584 };
    expect(nearestSuccessor(retired, [far, SUMMIT, retired])?.ref).toBe("W6/CT-274");
  });

  it("returns null when nothing current is that close", () => {
    const twoKmAway = { ...SUMMIT, lat: 34.0938, lon: -118.6584 };
    expect(nearestSuccessor(retired, [twoKmAway])).toBeNull();
  });
});

describe("summarizeRegion", () => {
  it("aggregates counts and ranges", () => {
    const region = summarizeRegion("W6/CT", [
      SUMMIT,
      { ...SUMMIT, ref: "W6/CT-001", altitude: 3068, points: 10, activations: 0 },
    ]);
    expect(region).toMatchObject({
      name: "Transverse Ranges",
      summits: 2,
      activated: 1,
      minAltitude: 863,
      maxAltitude: 3068,
      minPoints: 2,
      maxPoints: 10,
    });
  });
});

describe("breadcrumbs", () => {
  it("links a summit to its association and region with absolute URLs", () => {
    const data = breadcrumbStructuredData(summitCrumbs(SUMMIT)) as {
      itemListElement: Array<{ position: number; item: string }>;
    };
    expect(data.itemListElement.map((i) => i.item)).toEqual([
      "https://matsubo.github.io/sota-peak-finder/associations",
      "https://matsubo.github.io/sota-peak-finder/association/w6",
      "https://matsubo.github.io/sota-peak-finder/region/w6-ct",
      "https://matsubo.github.io/sota-peak-finder/summit/w6-ct-274",
    ]);
  });
});
