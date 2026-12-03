import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';

/** Skip the first-launch tutorial by pre-seeding the settings store. */
export async function seedSettings(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    try {
      localStorage.setItem('slotcar.settings', JSON.stringify({ tutorialDone: true }));
    } catch { /* storage unavailable: the tutorial fallback below handles it */ }
  });
}

/** Collects uncaught page errors so a test can assert there were none. */
export function collectPageErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`${err.name}: ${err.message}`));
  return errors;
}

/** Load the game and wait for the main menu (dismissing the tutorial if it shows anyway). */
export async function openGame(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('canvas').first()).toBeAttached();
  await expect(page.locator('.menu-wrap')).toBeVisible();
  const skip = page.locator('.modal-backdrop [data-tutorial="skip"]');
  if (await skip.isVisible()) await skip.click();
  // The dev-mode hook is set in the Game constructor.
  await page.waitForFunction(() => (window as any).__game != null);
}

/** A fresh, isolated browser context + page with the tutorial pre-skipped. */
export async function newGamePage(browser: Browser): Promise<{ context: BrowserContext; page: Page; errors: string[] }> {
  const context = await browser.newContext();
  await seedSettings(context);
  const page = await context.newPage();
  const errors = collectPageErrors(page);
  return { context, page, errors };
}

/** Reads a field of the game's current race snapshot (private at TS level, public at runtime). */
export function sessionPhase(page: Page): Promise<string | null> {
  return page.evaluate(() => (window as any).__game?.snapshot?.session?.phase ?? null);
}
