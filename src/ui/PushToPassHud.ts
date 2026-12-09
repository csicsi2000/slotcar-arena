import type { CarVisual, SessionState } from '../core/types';
import { keyIcons, padIcons } from './ControlGlyphs';
import './push.css';

/** What the driving HUD shows about push-to-pass for the local car. */
export interface PushHudInfo {
  mode: 'boost' | 'drs';
  /** Boost: seconds left and the race budget. */
  left: number;
  budget: number;
  /** Boost or DRS working on the car right now. */
  active: boolean;
  /** DRS: eligible for the zone ahead / in a zone right now / DRS is on
   * (lap 2 onwards, no safety car). */
  armed: boolean;
  inZone: boolean;
  enabled: boolean;
}

/** The HUD info for a car in a push-to-pass race, or null without one. */
export function pushHudInfo(
  session: Pick<SessionState, 'type' | 'phase' | 'pushToPass' | 'boostBudget'>,
  car: Pick<CarVisual, 'boostLeft' | 'drsArmed' | 'push' | 'lap'> | undefined,
  extra: { inZone: boolean; enabled: boolean },
): PushHudInfo | null {
  if (!session.pushToPass || session.type !== 'race' || !car) return null;
  return {
    mode: session.pushToPass,
    left: car.boostLeft ?? 0,
    budget: session.boostBudget ?? 0,
    active: !!car.push,
    armed: !!car.drsArmed,
    inZone: extra.inZone,
    enabled: extra.enabled,
  };
}

/** Meter text and state class: `[label, value, class]`. */
export function pushMeterText(info: PushHudInfo): [string, string, string] {
  if (info.mode === 'boost') {
    const empty = info.left <= 0.05;
    return ['BOOST', empty ? 'EMPTY' : `${info.left.toFixed(1)} s`, info.active ? 'active' : empty ? 'empty' : 'ready'];
  }
  if (info.active) return ['DRS', 'OPEN', 'active'];
  if (info.armed) return ['DRS', info.inZone ? 'HOLD BOOST' : 'AVAILABLE', 'ready'];
  if (!info.enabled) return ['DRS', 'DISABLED', 'empty'];
  return ['DRS', 'WITHIN 1 s', 'idle'];
}

/** The DRS flag's lasting state: the flap open, or the car in a zone it may
 * open it in. Null when the flag has nothing lasting to say. */
export function drsFlagState(info: PushHudInfo | null): 'open' | 'zone' | null {
  if (!info || info.mode !== 'drs') return null;
  if (info.active) return 'open';
  if (info.armed && info.inZone && info.enabled) return 'zone';
  return null;
}

/** Seconds the brief DRS ENABLED / DRS AVAILABLE flashes stay up. */
const DRS_FLASH = 2.2;

/**
 * Push-to-pass on the driving HUD: a meter in the speed card (boost budget,
 * or the DRS state) and a hold-to-boost button next to the lane-change
 * button, on desktop and in the touch layout (which is also the party-mode
 * phone controller). Everything stays hidden outside push-to-pass races.
 */
export class PushToPassHud {
  /** True while an on-screen BOOST button is held. */
  held = false;
  private meter: HTMLElement | null = null;
  private bar: HTMLElement | null = null;
  private label: HTMLElement | null = null;
  private value: HTMLElement | null = null;
  private buttons: HTMLElement[] = [];
  private shown = false;
  /** The centre DRS flag: OPEN while the flap is open, HOLD in a zone the
   * car may open it in, and a brief flash when DRS is enabled for the race
   * or the car gets within a second at a detection line. */
  readonly drsFlag: HTMLElement;
  private flagKey = '';
  private flash: { text: string; until: number } | null = null;
  private wasEnabled = false;
  private wasArmed = false;

  constructor(private hud: HTMLElement) {
    this.drsFlag = document.createElement('div');
    this.drsFlag.className = 'drs-flag';
    this.drsFlag.id = 'hud-drs-flag';
    this.drsFlag.setAttribute('role', 'status');
    this.drsFlag.setAttribute('aria-live', 'polite');
    this.drsFlag.style.display = 'none';
    hud.appendChild(this.drsFlag);
    const card = hud.querySelector('.speed-card');
    if (card) {
      const meter = document.createElement('div');
      meter.className = 'push-meter';
      meter.style.display = 'none';
      meter.setAttribute('role', 'status');
      meter.innerHTML = '<span class="push-label"></span><b class="push-value"></b><div class="push-bar"><div></div></div>';
      card.insertBefore(meter, card.querySelector('.speed-bar'));
      this.meter = meter;
      this.label = meter.querySelector('.push-label');
      this.value = meter.querySelector('.push-value');
      this.bar = meter.querySelector('.push-bar > div');
    }
    const desktop = hud.querySelector('.hold-buttons');
    if (desktop) {
      const btn = document.createElement('button');
      btn.className = 'boost-button boost-hold';
      btn.innerHTML = `BOOST<small>hold<span class="glyphs">${keyIcons(['Shift'])}${padIcons(['LT'])}</span></small>`;
      desktop.appendChild(btn);
      this.buttons.push(btn);
    }
    const mobile = hud.querySelector('.mobile-actions');
    if (mobile) {
      const btn = document.createElement('button');
      btn.className = 'mobile-boost boost-hold';
      btn.innerHTML = 'BOOST<small>hold</small>';
      mobile.insertBefore(btn, mobile.querySelector('.mobile-lane'));
      this.buttons.push(btn);
    }
    for (const btn of this.buttons) {
      btn.style.display = 'none';
      this.bindHold(btn);
    }
  }

  /** A held button, tracking its own pointer like the lane-change button. */
  private bindHold(btn: HTMLElement): void {
    let pointer: number | null = null;
    btn.addEventListener('pointerdown', (e) => {
      if (pointer !== null) return;
      e.preventDefault();
      e.stopPropagation();
      try { btn.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      pointer = e.pointerId;
      this.held = true;
      btn.classList.add('active');
    });
    const up = (e: PointerEvent) => {
      if (pointer !== e.pointerId) return;
      pointer = null;
      this.held = false;
      btn.classList.remove('active');
    };
    btn.addEventListener('pointerup', up);
    btn.addEventListener('pointercancel', up);
    btn.addEventListener('lostpointercapture', up);
  }

  /** Drop a half-finished hold (menu opened). */
  reset(): void {
    this.held = false;
    this.flash = null;
    for (const btn of this.buttons) btn.classList.remove('active');
  }

  /** Light the buttons while the boost control is held by any means. */
  setFeedback(held: boolean): void {
    for (const btn of this.buttons) btn.classList.toggle('active', held);
  }

  update(info: PushHudInfo | null): void {
    const show = !!info;
    if (show !== this.shown) {
      this.shown = show;
      if (this.meter) this.meter.style.display = show ? '' : 'none';
      for (const btn of this.buttons) btn.style.display = show ? '' : 'none';
      this.hud.classList.toggle('push-race', show);
      if (!show) this.reset();
    }
    this.updateFlag(info);
    if (!info || !this.meter) return;
    const [label, value, state] = pushMeterText(info);
    const cls = `push-meter ${info.mode} ${state}`;
    if (this.meter.className !== cls) this.meter.className = cls;
    if (this.label && this.label.textContent !== label) this.label.textContent = label;
    if (this.value && this.value.textContent !== value) this.value.textContent = value;
    const fill = info.mode === 'boost'
      ? (info.budget > 0 ? Math.max(0, Math.min(1, info.left / info.budget)) : 0)
      : info.active || info.armed ? 1 : 0;
    const width = `${Math.round(fill * 100)}%`;
    if (this.bar && this.bar.style.width !== width) this.bar.style.width = width;
    const caption = info.mode === 'drs' ? 'DRS' : 'BOOST';
    for (const btn of this.buttons) {
      const first = btn.firstChild;
      if (first && first.nodeType === 3 && first.textContent !== caption) first.textContent = caption;
      btn.classList.toggle('armed', info.mode === 'drs' ? info.armed : info.left > 0.05);
      // Lit only while the boost / flap is actually working, not just held.
      btn.classList.toggle('working', info.active);
      btn.classList.toggle('drs', info.mode === 'drs');
    }
  }

  private updateFlag(info: PushHudInfo | null): void {
    const now = performance.now() / 1000;
    const drs = info?.mode === 'drs' ? info : null;
    // Flashes on the moment DRS switches on for the race, and each time the
    // car earns it at a detection line.
    if (drs && drs.enabled && !this.wasEnabled) this.flash = { text: 'ENABLED', until: now + DRS_FLASH };
    else if (drs && drs.armed && !this.wasArmed && !drs.inZone && !drs.active) this.flash = { text: 'AVAILABLE', until: now + DRS_FLASH };
    this.wasEnabled = !!drs?.enabled;
    this.wasArmed = !!drs?.armed;
    if (!drs || (this.flash && now >= this.flash.until)) this.flash = null;

    const state = drsFlagState(drs);
    const key = state ?? (this.flash ? `flash:${this.flash.text}` : '');
    if (key === this.flagKey) return;
    this.flagKey = key;
    if (!key) {
      this.drsFlag.style.display = 'none';
      return;
    }
    const text = state === 'open' ? 'OPEN'
      : state === 'zone' ? `HOLD<span class="glyphs">${keyIcons(['Shift'])}${padIcons(['LT'])}</span>`
        : this.flash!.text;
    this.drsFlag.className = `drs-flag ${state ?? 'flash'}`;
    this.drsFlag.innerHTML = `<span class="drs-wing" aria-hidden="true"><i></i></span><b>DRS</b><span class="drs-state">${text}</span>`;
    this.drsFlag.style.display = '';
  }
}

// ---------- Party-mode broadcast graphics ----------

/** Timing-tower tag for a car: BOOST or DRS while it is working, a dim DRS
 * while the car is eligible for the zone ahead. Empty otherwise. */
export function pushTowerTag(car: Pick<CarVisual, 'push' | 'drsArmed'>, mode: SessionState['pushToPass']): string {
  if (!mode) return '';
  if (car.push === 'boost') return '<em class="push boost">BOOST</em>';
  if (car.push === 'drs') return '<em class="push drs">DRS</em>';
  if (mode === 'drs' && car.drsArmed) return '<em class="push drs armed">DRS</em>';
  return '';
}

/** Lower-third stat for the car on camera: the boost budget as a meter, or
 * the DRS state. Empty outside push-to-pass races. */
export function pushCardStat(
  car: Pick<CarVisual, 'push' | 'drsArmed' | 'boostLeft'>, session: Pick<SessionState, 'pushToPass' | 'boostBudget'>,
): string {
  if (session.pushToPass === 'boost') {
    const budget = session.boostBudget ?? 0;
    const f = budget > 0 ? Math.max(0, Math.min(1, (car.boostLeft ?? 0) / budget)) : 0;
    return `<span><small>Boost</small><span class="bc-meter push ${car.push ? 'on' : ''}"><i style="width:${Math.round(f * 100)}%"></i></span></span>`;
  }
  if (session.pushToPass === 'drs') {
    const state = car.push === 'drs' ? 'OPEN' : car.drsArmed ? 'AVAIL' : '–';
    return `<span><small>DRS</small><b class="push-drs ${car.push ? 'on' : car.drsArmed ? 'armed' : ''}">${state}</b></span>`;
  }
  return '';
}
