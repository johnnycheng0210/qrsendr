import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { expect, openReceiver, pair, test } from "./fixtures.ts";

/** WCAG 2.1 AA violations on the current screen (contrast, names, roles, …). */
async function violations(page: Page) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

for (const scheme of ["light", "dark"] as const) {
  test(`main screens meet WCAG AA (${scheme})`, async ({ pc, phone, files }) => {
    await pc.emulateMedia({ colorScheme: scheme });
    await phone.emulateMedia({ colorScheme: scheme });
    await openReceiver(pc);
    await pc.waitForTimeout(400); // let entry animations settle before measuring contrast
    expect(await violations(pc), "PC: QR screen").toEqual([]);

    await pair(pc, phone);
    await phone.waitForTimeout(400);
    expect(await violations(pc), "PC: connected").toEqual([]);
    expect(await violations(phone), "phone: picker").toEqual([]);

    const f = files.create("IMG_0001.HEIC", 1000);
    await phone.getByTestId("pick-files").setInputFiles([f.path]);
    await expect(pc.getByTestId("incoming")).toBeVisible();
    await pc.waitForTimeout(400);
    expect(await violations(pc), "PC: incoming").toEqual([]);

    const extra = await phone.context().newPage();
    await extra.emulateMedia({ colorScheme: scheme });
    for (const path of ["/privacy", "/"]) {
      await extra.goto(path);
      await extra.waitForTimeout(400);
      expect(await violations(extra), `page ${path}`).toEqual([]);
    }
    await extra.close();

    // The Disconnect control is a real, named button.
    await expect(pc.getByRole("button", { name: /Disconnect from your iPhone/ })).toBeVisible();
    await expect(phone.getByRole("button", { name: "Disconnect from your PC" })).toBeVisible();
  });
}
