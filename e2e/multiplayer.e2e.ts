import { test, expect } from '@playwright/test';
import { newGamePage, openGame, sessionPhase } from './helpers';

/**
 * Two isolated browser contexts connect over WebRTC through the manual
 * invite/reply link flow — no PeerJS server or internet needed. STUN is
 * switched off on both sides so ICE uses local candidates only.
 */
test('host and guest connect via manual links, then race together', async ({ browser }) => {
  test.setTimeout(120_000);
  const host = await newGamePage(browser);
  const guest = await newGamePage(browser);
  try {
    await openGame(host.page);
    await openGame(guest.page);

    // ---- Host: open the network panel and create an invite link ----
    await host.page.locator('[data-menu="host"]').click();
    const hostModal = host.page.locator('.modal-backdrop').filter({ has: host.page.locator('#net-stun') });
    await expect(hostModal).toBeVisible();
    await hostModal.locator('#net-stun').uncheck();
    await hostModal.locator('details.net-manual > summary').click();
    await hostModal.locator('[data-net="invite"]').click();
    const hostOffer = hostModal.locator('#net-offer');
    await expect(hostOffer).not.toHaveValue('', { timeout: 20_000 });
    const invite = await hostOffer.inputValue();

    // ---- Guest: paste the invite, generate the reply ----
    await guest.page.locator('[data-menu="join"]').click();
    const guestModal = guest.page.locator('.modal-backdrop').filter({ has: guest.page.locator('#net-stun') });
    await expect(guestModal).toBeVisible();
    await guestModal.locator('#net-stun').uncheck();
    await guestModal.locator('details.net-manual > summary').click();
    await guestModal.locator('#net-offer').fill(invite);
    await guestModal.locator('[data-net="answer"]').click();
    const guestAnswer = guestModal.locator('#net-answer');
    await expect(guestAnswer).not.toHaveValue('', { timeout: 20_000 });
    const reply = await guestAnswer.inputValue();

    // ---- Host: accept the reply ----
    await hostModal.locator('#net-answer').fill(reply);
    await hostModal.locator('[data-net="accept"]').click();

    await expect.poll(
      () => guest.page.evaluate(() => (window as any).__game.carIdAssigned === true),
      { timeout: 20_000 },
    ).toBe(true);
    await expect.poll(
      () => host.page.evaluate(() => (window as any).__game.net.roster.peerCars.size as number),
      { timeout: 20_000 },
    ).toBe(1);

    // ---- The guest readies up in the lobby; the host waits for it ----
    await guest.page.evaluate(() => (window as any).__game.handleAction('lobby-ready'));
    await expect.poll(
      () => host.page.evaluate(() => (window as any).__game.net.roster.lobbyReady.size as number),
      { timeout: 10_000 },
    ).toBe(1);

    // ---- Host starts a race; the guest's snapshot follows ----
    // Hosting drops the host straight into a live (practice) session behind
    // the network panel, so the race is started from the HUD's session controls.
    await hostModal.locator('[data-modal="close"]').click();
    // Whichever start button is on screen (the menu may sit over the HUD).
    const start = host.page.locator('[data-menu="quick"]:visible, .hud [data-hud="race"]:visible').first();
    await expect(start).toBeVisible();
    await start.click();

    const session = (page: typeof host.page) => page.evaluate(() => {
      const s = (window as any).__game?.snapshot?.session;
      return s ? `${s.type}:${s.phase}` : null;
    });
    await expect.poll(() => session(host.page), { timeout: 20_000 }).toMatch(/^race:(countdown|running)$/);
    await expect.poll(() => session(guest.page), { timeout: 20_000 }).toMatch(/^race:(countdown|running)$/);
    expect(await sessionPhase(guest.page)).not.toBe('idle');

    expect(host.errors).toEqual([]);
    expect(guest.errors).toEqual([]);
  } finally {
    await host.context.close();
    await guest.context.close();
  }
});
