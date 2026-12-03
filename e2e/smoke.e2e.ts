import { test, expect } from '@playwright/test';
import { newGamePage, openGame, sessionPhase } from './helpers';

test('boots to the main menu without page errors', async ({ browser }) => {
  const { context, page, errors } = await newGamePage(browser);
  await openGame(page);
  await expect(page.locator('[data-menu="quick"]')).toBeVisible();
  // Give the render loop a moment to surface any runtime error.
  await page.waitForTimeout(1000);
  expect(errors).toEqual([]);
  await context.close();
});

test('quick race: lights go out and the throttle moves the local car', async ({ browser }) => {
  const { context, page, errors } = await newGamePage(browser);
  await openGame(page);

  await page.locator('[data-menu="quick"]').click();
  await expect(page.locator('.hud')).toBeVisible();

  // F1 start lights take ~4-7 s before the session switches to 'running'.
  await expect.poll(() => sessionPhase(page), { timeout: 20_000 }).toBe('running');

  const localCar = () => page.evaluate(() => {
    const g = (window as any).__game;
    const car = g.snapshot?.cars.find((c: { id: number }) => c.id === (g.localId ?? 0));
    return car ? { s: car.s as number, speed: car.speed as number } : null;
  });
  const before = await localCar();
  expect(before).not.toBeNull();

  // Make sure the page has keyboard focus so the game key listener sees the key.
  await page.locator('canvas').first().focus().catch(() => {});
  await page.keyboard.down('w');
  try {
    await expect.poll(async () => (await localCar())?.speed ?? 0, { timeout: 8_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(2000);
  } finally {
    await page.keyboard.up('w');
  }
  const after = await localCar();
  expect(after).not.toBeNull();
  expect(after!.s).not.toBe(before!.s);
  expect(await sessionPhase(page)).toBe('running');

  expect(errors).toEqual([]);
  await context.close();
});
