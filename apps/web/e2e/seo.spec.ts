/** Search: static landing pages, home page content, robots/sitemap, noindex for private links. */
import { pages } from "../seo/pages.ts";
import { expect, test } from "./fixtures.ts";

test.describe("search", () => {
  for (const p of pages) {
    test(`landing page /${p.slug}/ works without JavaScript`, async ({ browser, baseURL }) => {
      const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      const res = await page.goto(`/${p.slug}/`);
      expect(res?.status()).toBe(200);
      await expect(page).toHaveTitle(p.title);
      await expect(page.locator("h1")).toHaveText(p.h1);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`/${p.slug}/$`));
      await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", p.description);
      const ld = JSON.parse((await page.locator('script[type="application/ld+json"]').textContent())!);
      expect(ld["@graph"].map((n: { "@type": string }) => n["@type"])).toEqual(["HowTo", "FAQPage"]);
      expect(await page.locator("details").count()).toBe(p.faq.length);
      await expect(page.getByRole("link", { name: "Open QRsendr" }).first()).toHaveAttribute("href", "/");
      expect(errors).toEqual([]);
      await context.close();
    });
  }

  test("home page has readable content for search engines, only on /", async ({ pc, phone, browser, baseURL }) => {
    // Without JavaScript, the static section is there.
    const ctx = await browser.newContext({ baseURL, javaScriptEnabled: false });
    const raw = await ctx.newPage();
    await raw.goto("/");
    await expect(raw.locator("#faq summary").first()).toContainText("AirDrop for Windows");
    expect(JSON.parse((await raw.locator('script[type="application/ld+json"]').textContent())!)["@graph"][0]["@type"]).toBe("WebApplication");
    await ctx.close();
    // In the app: shown under the PC's QR code, gone on pairing and privacy pages.
    await pc.goto("/");
    await expect(pc.locator("#about")).toBeVisible();
    // Collapsed behind one quiet button so the app stays clean; opens on click.
    await expect(pc.locator("#faq")).toBeHidden();
    await pc.getByRole("button", { name: "FAQ" }).click();
    await expect(pc.getByRole("button", { name: "FAQ" })).toHaveAttribute("aria-expanded", "true");
    await expect(pc.locator("#faq summary").first()).toBeVisible();
    await pc.locator("#faq summary").first().click();
    await expect(pc.locator("#faq details").first()).toHaveAttribute("open", "");
    await phone.goto(`/r/${"0".repeat(32)}`);
    await expect(phone.locator("#about")).toHaveCount(0);
    await phone.goto("/privacy");
    await expect(phone.locator("#about")).toHaveCount(0);
  });

  test("robots.txt, sitemap and noindex on private links", async ({ request }) => {
    const robots = await (await request.get("/robots.txt")).text();
    expect(robots).toContain("Disallow: /r/");
    expect(robots).toMatch(/Sitemap: .*\/sitemap\.xml/);
    const sitemap = await (await request.get("/sitemap.xml")).text();
    for (const p of pages) expect(sitemap).toContain(`/${p.slug}/</loc>`);
    const pairing = await request.get(`/r/${"1".repeat(32)}`);
    expect(pairing.headers()["x-robots-tag"]).toContain("noindex");
    const home = await request.get("/");
    expect(home.headers()["x-robots-tag"]).toBeUndefined();
  });
});
