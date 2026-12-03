import './style.css';
import './pwa';
import { Game } from './core/Game';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui-root') as HTMLElement;

if (!canvas || !uiRoot) {
  throw new Error('Game container elements are missing from index.html');
}

new Game(canvas, uiRoot);
