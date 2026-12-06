/**
 * Progressive Web App glue: registers the service worker (production builds
 * only) and captures the browser's install prompt so the menu can offer an
 * "Install app" button.
 *
 *   canInstall()      true once the browser has offered an install prompt
 *   promptInstall()   shows it; resolves true if the user accepted
 *   'slotcar:installable' window event: fired when canInstall() becomes true
 *   updateReady()     true once a new build is installed and waiting
 *   applyUpdate()     activates it and reloads onto it
 *   'slotcar:update' window event: fired when updateReady() becomes true
 */

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export const INSTALLABLE_EVENT = 'slotcar:installable';
export const UPDATE_EVENT = 'slotcar:update';

let waiting: ServiceWorker | null = null;
/** This tab asked for the update: reload once the new worker takes over. */
let reloadOnTakeover = false;

export function updateReady(): boolean {
  return waiting !== null;
}

/** Activate the waiting build and reload this tab onto it. */
export function applyUpdate(): void {
  if (!waiting) return;
  reloadOnTakeover = true;
  waiting.postMessage({ type: 'SKIP_WAITING' });
}

function offer(worker: ServiceWorker | null): void {
  // No controller yet means this is the first install, not an update.
  if (!worker || !navigator.serviceWorker.controller) return;
  waiting = worker;
  window.dispatchEvent(new CustomEvent(UPDATE_EVENT));
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;

export function canInstall(): boolean {
  return deferredPrompt !== null;
}

export async function promptInstall(): Promise<boolean> {
  const evt = deferredPrompt;
  if (!evt) return false;
  // A prompt event can only be used once.
  deferredPrompt = null;
  await evt.prompt();
  const choice = await evt.userChoice;
  return choice.outcome === 'accepted';
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // keep the mini-infobar away; the menu offers install instead
    deferredPrompt = e as BeforeInstallPromptEvent;
    window.dispatchEvent(new CustomEvent(INSTALLABLE_EVENT));
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
  });

  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      // Relative to the page, so it works from the GitHub Pages sub-path.
      navigator.serviceWorker.register('./sw.js', { scope: './' }).then((reg) => {
        offer(reg.waiting);
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing;
          worker?.addEventListener('statechange', () => {
            if (worker.state === 'installed') offer(worker);
          });
        });
        // A long-lived tab checks for a new deploy now and then.
        window.setInterval(() => { void reg.update().catch(() => {}); }, 30 * 60 * 1000);
      }).catch((err) => {
        console.warn('Service worker registration failed', err);
      });
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        waiting = null;
        if (reloadOnTakeover) {
          reloadOnTakeover = false;
          window.location.reload();
        }
      });
    });
  }
}
