import { clamp, emptyInput, type CarInput } from './types';
import { PAD } from '../ui/controls';
import type { GameSettings, KeyBindings } from './Settings';

/** What the input layer needs from the rest of the game. */
export interface InputHooks {
  canvas: HTMLCanvasElement;
  /** On-screen controls (throttle lever, touch pedal, hold buttons) — player 1. */
  screen(): { throttle: number; lane: boolean; horn: boolean; boost?: boolean };
  /** True while a menu or modal covers the game: no driving, no hotkeys. */
  blocked(): boolean;
  unlockAudio(): void;
  zoomBy(wheelDelta: number): void;
  zoomByScale(scale: number): void;
  panBy(dx: number, dy: number): void;
  /** A hotkey or gamepad button: camera (per player), menu, ready, zoom. */
  action(name: 'camera' | 'menu' | 'ready' | 'zoom-in' | 'zoom-out', player: number): void;
}

interface PadState {
  throttle: number;
  lane: boolean;
  horn: boolean;
  boost: boolean;
}

/**
 * Every way a human drives: keyboard (rebindable, with a second key set for
 * a shared-keyboard split screen), mouse, touch gestures and up to two
 * standard gamepads. `input(player)` returns that player's controller
 * state for this frame.
 */
export class InputController {
  /** Two local players share this screen. */
  split = false;
  private keys = new Set<string>();
  private inputs: CarInput[] = [emptyInput(), emptyInput()];
  private pads: (PadState | null)[] = [null, null];
  /** The physical pad behind each player, for its motors. */
  private padOf: (Gamepad | null)[] = [null, null];
  /** Per player: when the running rumble ends and how strong it is. */
  private rumbling = [{ until: 0, level: 0 }, { until: 0, level: 0 }];
  private padPrev: Set<number>[] = [new Set(), new Set()];
  private pointerDown = false;
  private rightDown = false;
  private panning = false;
  private lastPointer = { x: 0, y: 0 };
  private touchPoints = new Map<number, { x: number; y: number }>();
  /** Lane-change presses since the last takeLanePress, per player, so a
   * key tap shorter than one frame is never lost. */
  private lanePresses = [false, false];
  /** A left click since the last takeClickPress (stops the pit-crew dial). */
  private clickPresses = false;
  private gesture: { dist: number; mx: number; my: number } | null = null;

  constructor(private hooks: InputHooks, private settings: () => GameSettings) {
    this.bind();
  }

  /** True once for every lane-change press (key or right mouse button)
   * since the previous call. */
  takeLanePress(player = 0): boolean {
    const pressed = this.lanePresses[player];
    this.lanePresses[player] = false;
    return pressed;
  }

  /** True once for every left mouse click on the game since the previous
   * call (player 1 only — the mouse is theirs). */
  takeClickPress(): boolean {
    const pressed = this.clickPresses;
    this.clickPresses = false;
    return pressed;
  }

  /** Number of gamepads currently assigned to a player. */
  gamepadConnected(player = 0): boolean {
    return !!this.pads[player];
  }

  get anyGamepad(): boolean {
    return this.pads.some(Boolean);
  }

  /** The key set each player drives with right now. In split screen the
   * first player loses any key that the second player owns. */
  bindings(player: number): KeyBindings {
    const s = this.settings();
    if (player === 1) return s.keys2;
    if (!this.split) return s.keys;
    const taken = new Set(Object.values(s.keys2).flat());
    const own = (list: string[]) => list.filter((k) => !taken.has(k));
    return {
      throttle: own(s.keys.throttle),
      lane: own(s.keys.lane), horn: own(s.keys.horn), boost: own(s.keys.boost),
    };
  }

  /** Controller state for `player` (0 or 1) this frame. */
  input(player = 0): CarInput {
    const input = this.inputs[player];
    const k = this.bindings(player);
    const down = (list: string[]) => list.some((key) => this.keys.has(key));
    const pad = this.pads[player];
    const screen = player === 0 ? this.hooks.screen() : { throttle: 0, lane: false, horn: false };
    const mouse = player === 0;
    input.throttle = Math.max(
      mouse && this.pointerDown ? 1 : 0, down(k.throttle) ? 1 : 0, screen.throttle, pad?.throttle ?? 0,
    );
    input.laneChangeHeld = (mouse && this.rightDown) || screen.lane || down(k.lane) || !!pad?.lane;
    input.horn = screen.horn || down(k.horn) || !!pad?.horn;
    input.boost = !!screen.boost || down(k.boost) || !!pad?.boost;
    return input;
  }

  /**
   * Shake a player's controller (or, for player 1, the phone). A short jolt
   * outranks the steady grip rumble: a weaker effect never cuts one short.
   */
  rumble(player: number, level: number, ms: number): void {
    if (!this.settings().vibration || level <= 0.02) return;
    const now = performance.now();
    const state = this.rumbling[player];
    if (now < state.until && level <= state.level + 0.02) return;
    this.rumbling[player] = { until: now + ms, level };
    const pad = this.padOf[player];
    const motor = pad?.vibrationActuator;
    if (motor) {
      // Low buzz for effort, both motors for a hit.
      void motor.playEffect('dual-rumble', {
        duration: ms, strongMagnitude: clamp(level > 0.6 ? level : level * 0.35, 0, 1), weakMagnitude: clamp(level, 0, 1),
      })?.catch(() => { /* pad unplugged, or no motors */ });
    } else if (!pad && player === 0 && navigator.userActivation?.hasBeenActive !== false
      && document.documentElement.classList.contains('mobile-ui')) {
      // A phone has one speed: longer pulses feel stronger.
      navigator.vibrate?.(Math.round(ms * (0.15 + 0.5 * level)));
    }
  }

  /** Forget held keys and buttons (window blur, menu opened). */
  clear(): void {
    this.keys.clear();
    this.pointerDown = false;
    this.rightDown = false;
    this.clickPresses = false;
    this.touchPoints.clear();
    this.gesture = null;
  }

  /**
   * Poll the gamepads once per frame. Alone, the first pad drives player 1.
   * In split screen with two pads each player gets one; with a single pad
   * it goes to player 2 (player 1 has the keyboard and mouse).
   */
  poll(active: boolean): void {
    const all = typeof navigator !== 'undefined' && navigator.getGamepads
      ? Array.from(navigator.getGamepads()).filter((p): p is Gamepad => !!p && p.connected)
      : [];
    const assigned: (Gamepad | null)[] = [null, null];
    if (!this.split) assigned[0] = all[0] ?? null;
    else if (all.length >= 2) { assigned[0] = all[0]; assigned[1] = all[1]; }
    else assigned[1] = all[0] ?? null;

    for (let player = 0; player < 2; player++) {
      const pad = assigned[player];
      this.padOf[player] = pad;
      if (!pad) {
        this.pads[player] = null;
        this.padPrev[player].clear();
        continue;
      }
      const value = (i: number) => pad.buttons[i]?.value ?? 0;
      const pressed = (i: number) => !!pad.buttons[i]?.pressed;
      this.pads[player] = {
        throttle: clamp(Math.max(value(PAD.RT), -pad.axes[1] > 0.15 ? -pad.axes[1] : 0), 0, 1),
        lane: pressed(PAD.A) || pressed(PAD.RB),
        horn: pressed(PAD.X),
        boost: value(PAD.LT) > 0.5 || pressed(PAD.B),
      };
      const prev = this.padPrev[player];
      if (active && pressed(PAD.Y) && !prev.has(PAD.Y)) this.hooks.action('camera', player);
      // Start toggles the menu, so it also works while the menu is open.
      if (pressed(PAD.START) && !prev.has(PAD.START)) this.hooks.action('menu', player);
      prev.clear();
      for (let i = 0; i < pad.buttons.length; i++) if (pressed(i)) prev.add(i);
    }
  }

  private bind(): void {
    const canvas = this.hooks.canvas;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.hooks.zoomBy(e.deltaY);
    }, { passive: false });

    canvas.addEventListener('pointerdown', (e) => {
      this.hooks.unlockAudio();
      if (this.hooks.blocked()) return;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointer events */ }
      if (e.button === 1) {
        this.panning = true;
        this.lastPointer = { x: e.clientX, y: e.clientY };
        e.preventDefault();
        return;
      }
      if (e.button === 2) { this.rightDown = true; this.lanePresses[0] = true; return; }
      if (e.button !== 0) return;
      // Touch: throttle comes from the on-screen pedal. Two fingers control
      // the camera (pan + pinch zoom).
      const touch = e.pointerType === 'touch';
      if (touch) {
        this.touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.touchPoints.size >= 2) {
          this.pointerDown = false;
          this.panning = false;
          this.gesture = this.gestureState();
          e.preventDefault();
          return;
        }
      }
      if (!touch) {
        this.pointerDown = true;
        this.clickPresses = true;
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && this.touchPoints.has(e.pointerId)) {
        this.touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.gesture && this.touchPoints.size >= 2) {
          const next = this.gestureState();
          // A distance ratio is independent of how many pointermove events
          // the phone emits.
          if (next.dist > 0 && this.gesture.dist > 0) this.hooks.zoomByScale(next.dist / this.gesture.dist);
          this.hooks.panBy(next.mx - this.gesture.mx, next.my - this.gesture.my);
          this.gesture = next;
          e.preventDefault();
          return;
        }
      }
      if (this.panning) {
        this.hooks.panBy(e.clientX - this.lastPointer.x, e.clientY - this.lastPointer.y);
        this.lastPointer = { x: e.clientX, y: e.clientY };
      }
    });

    const release = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        this.touchPoints.delete(e.pointerId);
        if (this.touchPoints.size < 2) this.gesture = null;
      }
      if (e.button === 1) this.panning = false;
      if (e.button === 2) this.rightDown = false;
      else this.pointerDown = false;
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    window.addEventListener('blur', () => this.clear());

    window.addEventListener('keydown', (e) => {
      // Typing in a name / editor field must not drive the car or camera.
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (target?.closest?.('[data-key-capture]')) return;
      this.hooks.unlockAudio();
      const key = e.key.toLowerCase();
      const driving = [...Object.values(this.bindings(0)).flat(), ...(this.split ? Object.values(this.bindings(1)).flat() : [])];
      if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown', ' '].includes(key) || driving.includes(key)) {
        if (!this.hooks.blocked()) e.preventDefault();
      }
      this.keys.add(key);
      // Esc toggles the menu, so it must reach the game while the menu is up.
      if (key === 'escape' && !e.repeat) { this.hooks.action('menu', 0); return; }
      if (this.hooks.blocked() || e.repeat) return;
      if (this.bindings(0).lane.includes(key)) this.lanePresses[0] = true;
      if (this.split && this.bindings(1).lane.includes(key)) this.lanePresses[1] = true;
      if (key === 'c') this.hooks.action('camera', 0);
      if (key === 'v' && this.split) this.hooks.action('camera', 1);
      if (key === 'r') this.hooks.action('ready', 0);
      if (key === '+' || key === '=') this.hooks.action('zoom-in', 0);
      if (key === '-' || key === '_') this.hooks.action('zoom-out', 0);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
  }

  private gestureState(): { dist: number; mx: number; my: number } {
    const pts = [...this.touchPoints.values()].slice(0, 2);
    if (pts.length < 2) return { dist: 0, mx: 0, my: 0 };
    return {
      dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
      mx: (pts[0].x + pts[1].x) / 2,
      my: (pts[0].y + pts[1].y) / 2,
    };
  }
}
