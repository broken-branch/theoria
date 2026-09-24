import type { Page } from "@playwright/test";
import type { GuiServer, OpenTarget } from "../packages/gui/src/serve.ts";

export async function open(page: Page, gui: GuiServer, target?: OpenTarget): Promise<void> {
  await page.goto(gui.openUrl(target));
}
