import './fonts.css';
import './style.css';
import './pwa';
import { Game } from './core/Game';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui-root') as HTMLElement;

/** Replace the game with a readable failure screen instead of a blank page. */
function showFailure(title: string, detail: string): void {
  if (!uiRoot) return;
  uiRoot.innerHTML = '';
  const box = document.createElement('div');
  box.setAttribute('role', 'alert');
  box.style.cssText = [
    'position:fixed', 'inset:0', 'display:flex', 'flex-direction:column',
    'align-items:center', 'justify-content:center', 'gap:14px', 'padding:24px',
    'text-align:center', 'background:#070910', 'color:#e8edf7',
    'font-family:system-ui,-apple-system,"Segoe UI",sans-serif', 'z-index:99999',
  ].join(';');
  const heading = document.createElement('h1');
  heading.textContent = title;
  heading.style.cssText = 'margin:0;font-size:24px';
  const text = document.createElement('p');
  text.textContent = detail;
  text.style.cssText = 'margin:0;max-width:520px;opacity:.8;line-height:1.5';
  const reload = document.createElement('button');
  reload.textContent = 'Reload';
  reload.style.cssText = 'margin-top:8px;padding:10px 22px;border-radius:8px;border:0;cursor:pointer;background:#3ba7ff;color:#04121f;font-weight:700';
  reload.onclick = () => location.reload();
  box.append(heading, text, reload);
  uiRoot.appendChild(box);
}

function webglAvailable(): boolean {
  try {
    const probe = document.createElement('canvas');
    return !!(probe.getContext('webgl2') || probe.getContext('webgl') || probe.getContext('experimental-webgl'));
  } catch {
    return false;
  }
}

if (!canvas || !uiRoot) {
  throw new Error('Game container elements are missing from index.html');
}

if (!webglAvailable()) {
  showFailure('3D graphics are unavailable', 'This browser or device could not start WebGL. Try updating the browser or enabling hardware acceleration, then reload.');
} else {
  try {
    new Game(canvas, uiRoot);
    // A mobile GPU can lose its context (backgrounding, memory pressure).
    // Keep the page usable instead of leaving a frozen or blank canvas.
    canvas.addEventListener('webglcontextlost', (event) => {
      event.preventDefault();
      showFailure('The 3D view was interrupted', 'The graphics context was lost. Reload to rejoin; the race continues in the browser.');
    });
  } catch (err) {
    console.error('Could not start SlotCar Arena', err);
    showFailure('SlotCar Arena could not start', (err as Error)?.message || 'An unexpected error stopped the game from loading.');
  }
}
