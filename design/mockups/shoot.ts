import { chromium } from "@playwright/test";
import { fileURLToPath } from "node:url";

const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  for (const direction of ["light", "dark", "parchment"]) {
    await page.goto(new URL(`./${direction}/index.html`, import.meta.url).href);
    await page.evaluate(() => document.fonts.ready);
    for (const screen of ["new-run", "review"]) {
      const path = fileURLToPath(new URL(`./${direction}-${screen}.png`, import.meta.url));
      await page.locator(`#${screen}`).screenshot({ path, animations: "disabled" });
      process.stdout.write(`${path}\n`);
    }
  }
} finally {
  await browser.close();
}
