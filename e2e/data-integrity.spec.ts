import { type ConsoleMessage, expect, type Page, test } from "@playwright/test";

/**
 * Guards against the failure mode the shell-level specs cannot see: the app
 * renders its chrome perfectly while no summit data loads at all.
 *
 * A stale public/wasm/sqlite3.wasm once made SotaDatabase.init() throw on every
 * page load — zero summits anywhere — and the entire suite still passed, because
 * every assertion targeted headers and URLs. These tests assert on data, and
 * fail on console errors, so that class of regression cannot ship silently.
 */

const SUMMIT_REF = /[A-Z0-9]{1,3}\/[A-Z]{2}-\d{3,4}/;

/** Collects console errors and uncaught exceptions for the lifetime of a page. */
function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg: ConsoleMessage) => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });
  page.on("pageerror", (err: Error) => {
    errors.push(`pageerror: ${err.message}`);
  });
  return errors;
}

/**
 * Third-party APIs return stub payloads for the console checks.
 *
 * The app logs console.error when these fail, and this suite now gates
 * deployment, so leaving them live would let an outage at open-meteo or
 * sota.org.uk block a release for reasons that have nothing to do with the
 * change being shipped. Requests are still issued, so a Content-Security-Policy
 * that failed to allow these hosts is still caught.
 */
async function stubThirdPartyApis(page: Page): Promise<void> {
  await page.route(/api2\.sota\.org\.uk|api-db2\.sota\.org\.uk/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
  );
  await page.route(/api\.open-meteo\.com/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        elevation: 1000,
        daily: {
          time: [],
          weathercode: [],
          temperature_2m_max: [],
          temperature_2m_min: [],
          precipitation_sum: [],
          windspeed_10m_max: [],
          windgusts_10m_max: [],
        },
      }),
    }),
  );
}

test.describe("Summit data actually loads", () => {
  test("dashboard reports a realistic worldwide summit count", async ({ page }) => {
    await page.goto("/sota-peak-finder/");

    // The dashboard falls back to "0" whenever the database fails to initialise,
    // so a real count here is what proves SQLite loaded and queried successfully.
    const total = page.getByTestId("total-summits-value");
    await expect(total).toBeVisible({ timeout: 30000 });

    const parsed = Number((await total.innerText()).replace(/,/g, ""));
    expect(parsed).toBeGreaterThan(100000);
  });

  test("summits list renders real summit references", async ({ page }) => {
    await page.goto("/sota-peak-finder/summits");

    const firstRef = page.getByText(SUMMIT_REF).first();
    await expect(firstRef).toBeVisible({ timeout: 30000 });
    expect(await firstRef.innerText()).toMatch(SUMMIT_REF);
  });

  test("summit detail page renders that summit's own data", async ({ page }) => {
    await page.goto("/sota-peak-finder/summit/ja-so-001");

    await expect(page.getByText("JA/SO-001").first()).toBeVisible({ timeout: 30000 });
    // Altitude is read straight from the database, so its presence means the
    // row was found rather than the page merely rendering its skeleton.
    await expect(page.getByText(/\d+\s*m/).first()).toBeVisible({ timeout: 30000 });
  });

  test("region page lists that region's current summits", async ({ page }) => {
    await page.goto("/sota-peak-finder/region/ja-so");

    await expect(page.getByRole("heading", { level: 1, name: /^JA\/SO / })).toBeVisible({
      timeout: 30000,
    });
    await expect(page.getByRole("link", { name: "JA/SO-001", exact: true })).toBeVisible();
  });
});

test.describe("Pages load without console errors", () => {
  for (const route of [
    "/sota-peak-finder/",
    "/sota-peak-finder/summits",
    "/sota-peak-finder/bookmarks",
    "/sota-peak-finder/associations",
    // Exercises the widest set of external hosts -- map tiles, weather and the
    // SOTA APIs -- so it is what actually validates the Content-Security-Policy.
    "/sota-peak-finder/summit/ja-so-001",
  ]) {
    test(`no console errors on ${route}`, async ({ page }) => {
      const errors = collectPageErrors(page);
      await stubThirdPartyApis(page);

      await page.goto(route);
      await expect(page.locator("header")).toBeVisible({ timeout: 30000 });
      await page.waitForLoadState("networkidle");

      expect(errors, `Unexpected console output on ${route}:\n${errors.join("\n")}`).toEqual([]);
    });
  }
});
