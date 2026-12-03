/**
 * Progressive Web App glue: registers the service worker (production builds
 * only) and captures the browser's install prompt so the menu can offer an
 * "Install app" button.
 *
 *   canInstall()      true once the browser has offered an install prompt
 *   promptInstall()   shows it; resolves true if the user accepted
 *   'slotcar:installable' window event: fired when canInstall() becomes true
 */

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export const INSTALLABLE_EVENT = 'slotcar:installable';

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
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch((err) => {
        console.warn('Service worker registration failed', err);
      });
    });
  }
}
