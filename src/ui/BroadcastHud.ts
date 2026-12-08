import { CAR_COLORS, CAR_DESIGNS, formatTime, type CarVisual, type RaceSnapshot, type ResultRow } from '../core/types';
import type { BroadcastMoment, DirectorCall, TimingRow } from '../game/Broadcast';
import { pursuitResultText } from '../game/Pursuit';
import type { TrackModel } from '../track/TrackModel';
import { pushCardStat, pushTowerTag } from './PushToPassHud';
import { qrSvg } from './qr';
import { towerSectorsHtml } from './ProgressUi';
import './party.css';

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

function hex(n: number): string {
  return '#' + n.toString(16).padStart(6, '0');
}

function colorOf(index: number): string {
  return hex(CAR_COLORS[((index % CAR_COLORS.length) + CAR_COLORS.length) % CAR_COLORS.length]);
}

/** "+0.532", "+12.4", "+1 LAP". */
function gapText(gap: number | null, lapsDown: number): string {
  if (lapsDown > 0) return `+${lapsDown} LAP${lapsDown > 1 ? 'S' : ''}`;
  if (gap === null) return '';
  return `+${gap < 10 ? gap.toFixed(3) : gap.toFixed(1)}`;
}

/** Short clock for the top bar: 4:07 or 1:02:09. */
/** DOM writes only when the value changed (the TV HUD updates every frame). */
function setText(el: HTMLElement | null | undefined, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}
function setStyle(el: HTMLElement | null | undefined, prop: 'display' | 'opacity', value: string): void {
  if (el && el.style[prop] !== value) el.style[prop] = value;
}
function setClass(el: HTMLElement | null | undefined, name: string): void {
  if (el && el.className !== name) el.className = name;
}
function setAttr(el: Element, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function shortClock(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export interface BroadcastData {
  snap: RaceSnapshot;
  mapName: string;
  rows: TimingRow[];
  call: DirectorCall;
  /** The car the host pinned the cameras to, if any. */
  pinned: number | null;
  /** The room to join, shown in the corner so latecomers can still scan in. */
  join: { code: string; link: string } | null;
  /** An instant replay is on screen. */
  replay: string | null;
  /** Ids of human drivers (for the "AI" tag). */
  robots: Set<number>;
  /** Post-race awards strip under the podium (HTML), if any. */
  awardsHtml?: string;
}

/**
 * The party host's big-screen TV graphics: timing tower, top bar with the
 * clock and flags, lower-third for the car on camera, a live track map,
 * pop-ups for overtakes / fastest laps / incidents, start lights, replay
 * sting and the end-of-session classification.
 */
export class BroadcastHud {
  readonly el: HTMLElement;
  private emit: (action: string, payload?: any) => any;
  private track: TrackModel | null = null;
  private mapDots = new Map<number, SVGCircleElement>();
  private mapOrder = '';
  private lastCard = -Infinity;
  private cardCarId = -1;
  private cardHtmlNow = '';
  private rowsHtml = '';
  private elCache = new Map<string, HTMLElement>();
  private listCache = new Map<string, HTMLElement[]>();

  /** Elements by id, looked up once. */
  private readonly byIdCached = (id: string): HTMLElement => {
    let el = this.elCache.get(id);
    if (!el || !el.isConnected) {
      el = this.el.querySelector<HTMLElement>(`#${id}`)!;
      if (el) this.elCache.set(id, el);
    }
    return el;
  };

  private allCached(selector: string): HTMLElement[] {
    let list = this.listCache.get(selector);
    if (!list || list.some((el) => !el.isConnected)) {
      list = [...this.el.querySelectorAll<HTMLElement>(selector)];
      this.listCache.set(selector, list);
    }
    return list;
  }
  private lastTower = 0;
  private towerMode: 'interval' | 'leader' = 'interval';
  private towerModeAt = 0;
  private gained = new Map<number, number>();
  private prevPos = new Map<number, number>();
  private joinKey = '';
  private resultsKey = '';
  private visible = false;
  private helpUntil = 0;

  constructor(root: HTMLElement, emit: (action: string, payload?: any) => any) {
    this.emit = emit;
    this.el = document.createElement('div');
    this.el.className = 'bc';
    this.el.style.display = 'none';
    this.el.innerHTML = `
      <div class="bc-tower">
        <div class="bc-tower-head"><span class="bc-logo">SC</span><b id="bc-lap">LAP –</b></div>
        <div class="bc-tower-mode" id="bc-tower-mode">Interval</div>
        <div class="bc-rows" id="bc-rows"></div>
      </div>
      <div class="bc-top">
        <span class="bc-live"><i></i>LIVE</span>
        <span class="bc-circuit" id="bc-circuit"></span>
        <span class="bc-session" id="bc-session"></span>
        <span class="bc-clock" id="bc-clock"></span>
      </div>
      <div class="bc-flag" id="bc-flag" style="display:none"></div>
      <div class="bc-join" id="bc-join" style="display:none"></div>
      <div class="bc-lights" id="bc-lights" style="display:none">${'<span></span>'.repeat(5)}</div>
      <div class="bc-countdown" id="bc-countdown" style="display:none"></div>
      <div class="bc-moments" id="bc-moments"></div>
      <div class="bc-replay" id="bc-replay" style="display:none"><b>REPLAY</b><span id="bc-replay-label"></span></div>
      <div class="bc-lower" id="bc-lower">
        <div class="bc-caption" id="bc-caption"></div>
        <div class="bc-card" id="bc-card"></div>
      </div>
      <div class="bc-map" id="bc-map"></div>
      <div class="bc-results" id="bc-results" style="display:none"></div>
      <div class="bc-bar">
        <span class="bc-help" id="bc-help">Click a driver or press 1–9 to follow · A: auto director · Esc: lobby</span>
        <button class="btn small ghost" data-bc="auto" id="bc-auto">Auto director</button>
        <button class="btn small ghost" data-bc="lobby">Lobby · Esc</button>
      </div>`;
    root.appendChild(this.el);
    this.el.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const row = target.closest<HTMLElement>('[data-car]');
      if (row) { this.emit('bc-pin', Number(row.dataset.car)); return; }
      const btn = target.closest<HTMLElement>('[data-bc]');
      if (!btn) return;
      const a = btn.dataset.bc!;
      if (a === 'auto') this.emit('bc-auto');
      else if (a === 'lobby') this.emit('open-menu');
      else this.emit(a);
    });
    window.addEventListener('keydown', (e) => {
      if (!this.visible || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return;
      if (/^[1-9]$/.test(e.key)) this.emit('bc-pin-pos', Number(e.key));
      else if (e.key === 'a' || e.key === 'A' || e.key === '0') this.emit('bc-auto');
    });
  }

  get isVisible(): boolean {
    return this.visible;
  }

  show(on: boolean): void {
    if (on && !this.visible) this.helpUntil = performance.now() + 12000;
    this.visible = on;
    this.el.style.display = on ? '' : 'none';
  }

  /** Draw the circuit for the live map once per track. */
  setTrack(track: TrackModel): void {
    this.track = track;
    this.mapDots.clear();
    this.mapOrder = '';
    const pts: { x: number; z: number }[] = [];
    const n = 220;
    for (let i = 0; i <= n; i++) pts.push(track.pointAt((i / n) * track.length, 0));
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    }
    const pad = 14;
    const w = maxX - minX + pad * 2;
    const h = maxZ - minZ + pad * 2;
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)},${p.z.toFixed(1)}`).join('') + 'Z';
    const start = track.pointAt(0, 0);
    const stroke = Math.max(w, h);
    this.el.querySelector('#bc-map')!.innerHTML = `
      <svg viewBox="${(minX - pad).toFixed(1)} ${(minZ - pad).toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)}" preserveAspectRatio="xMidYMid meet">
        <path d="${d}" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="${(stroke * 0.05).toFixed(1)}" stroke-linejoin="round"/>
        <path d="${d}" fill="none" stroke="rgba(240,245,255,0.85)" stroke-width="${(stroke * 0.012).toFixed(1)}" stroke-linejoin="round"/>
        <rect x="${(start.x - stroke * 0.012).toFixed(1)}" y="${(start.z - stroke * 0.03).toFixed(1)}" width="${(stroke * 0.024).toFixed(1)}" height="${(stroke * 0.06).toFixed(1)}" fill="#fff"/>
        <g id="bc-map-dots" data-r="${(stroke * 0.022).toFixed(2)}"></g>
      </svg>`;
  }

  /** A broadcast moment pops up on the right. */
  pushMoment(m: BroadcastMoment, colorIndex: number | undefined): void {
    const host = this.el.querySelector<HTMLElement>('#bc-moments')!;
    const card = document.createElement('div');
    card.className = `bc-moment ${m.kind}`;
    card.innerHTML = `<i style="background:${colorIndex !== undefined ? colorOf(colorIndex) : '#fff'}"></i>
      <div><small>${esc(m.title)}</small><b>${esc(m.text)}</b></div>`;
    host.prepend(card);
    while (host.childElementCount > 3) host.lastElementChild!.remove();
    window.setTimeout(() => card.classList.add('out'), 5200);
    window.setTimeout(() => card.remove(), 5800);
  }

  update(data: BroadcastData): void {
    if (!this.visible) return;
    const { snap } = data;
    const s = snap.session;
    const now = performance.now();
    const $ = this.byIdCached;
    const byId = new Map(snap.cars.map((c) => [c.id, c]));
    const race = s.type === 'race';
    const order = [...snap.cars].filter((c) => !c.ghost).sort((a, b) => a.position - b.position);
    const leader = order[0];

    // ----- Top bar -----
    setText($('bc-circuit'), data.mapName);
    const wk = snap.weekend;
    setText($('bc-session'), wk.active && wk.stage === 'grid' ? 'Starting grid' : s.type);
    let clock: string;
    if (race && s.totalLaps === 0 && s.timeLimit > 0) clock = shortClock(s.timeLimit - s.clock);
    else if (!race && s.timeLimit > 0) clock = shortClock(s.timeLimit - s.clock);
    else clock = shortClock(s.clock);
    setText($('bc-clock'), s.phase === 'countdown' || s.phase === 'finished' ? '' : clock);
    const lapNow = Math.min(s.totalLaps || Infinity, Math.max(1, leader?.lap ?? 1));
    const chase = race ? s.pursuit : undefined;
    setText($('bc-lap'), chase
      ? `LAP ${Math.min(chase.lapLimit, Math.max(1, chase.lap))}/${chase.lapLimit}`
      : race
        ? s.totalLaps > 0 ? `LAP ${s.phase === 'countdown' ? 1 : lapNow}/${s.totalLaps}` : `LAP ${lapNow}`
        : s.type === 'qualifying' ? 'QUALIFYING' : 'PRACTICE');

    const flag = $('bc-flag');
    if (s.phase === 'finished' && race) { setText(flag, chase ? 'PURSUIT OVER' : 'CHEQUERED FLAG'); setClass(flag, 'bc-flag chequered'); setStyle(flag, 'display', ''); }
    else if (snap.safety.active) { setText(flag, 'SAFETY CAR'); setClass(flag, 'bc-flag sc'); setStyle(flag, 'display', ''); }
    else if (chase && s.phase === 'running' && chase.lap >= chase.lapLimit) {
      setText(flag, 'FINAL LAP'); setClass(flag, 'bc-flag final'); setStyle(flag, 'display', '');
    } else if (race && !chase && s.phase === 'running' && s.totalLaps > 0 && leader && leader.lap === s.totalLaps && !leader.finished) {
      setText(flag, 'FINAL LAP'); setClass(flag, 'bc-flag final'); setStyle(flag, 'display', '');
    } else setStyle(flag, 'display', 'none');

    // ----- Start lights / countdown -----
    const lights = $('bc-lights');
    const countdown = $('bc-countdown');
    if (s.phase === 'countdown' && race) {
      setStyle(lights, 'display', '');
      this.allCached('#bc-lights span').forEach((el, i) => el.classList.toggle('on', i < s.startLights));
      setStyle(countdown, 'display', 'none');
    } else if (s.phase === 'countdown') {
      setStyle(lights, 'display', 'none');
      setStyle(countdown, 'display', '');
      setText(countdown, String(Math.max(1, Math.ceil(s.countdown))));
    } else {
      setStyle(lights, 'display', 'none');
      setStyle(countdown, 'display', 'none');
    }

    // ----- Timing tower (10 Hz) -----
    if (now - this.towerModeAt > 8000) {
      this.towerModeAt = now;
      this.towerMode = this.towerMode === 'interval' ? 'leader' : 'interval';
    }
    if (now - this.lastTower > 100) {
      this.lastTower = now;
      this.renderTower(data, order, byId);
    }

    // ----- Lower third -----
    const lower = $('bc-lower');
    const replay = $('bc-replay');
    setStyle(replay, 'display', data.replay ? '' : 'none');
    if (data.replay) setText($('bc-replay-label'), data.replay);
    const focus = data.call.carId !== null ? byId.get(data.call.carId) : undefined;
    const showLower = s.phase !== 'finished' && !!data.call.caption;
    setStyle(lower, 'display', showLower ? '' : 'none');
    if (showLower) {
      setText($('bc-caption'), data.call.caption);
      // The focus card changes a few times a second at most: rebuild it at
      // the tower's 10 Hz, and only when its markup changed.
      if (now - this.lastCard > 100 || (focus?.id ?? -1) !== this.cardCarId) {
        this.lastCard = now;
        this.cardCarId = focus?.id ?? -1;
        const html = focus ? this.cardHtml(focus, data, byId) : '';
        if (html !== this.cardHtmlNow) {
          this.cardHtmlNow = html;
          $('bc-card').innerHTML = html;
        }
      }
      setStyle($('bc-card'), 'display', focus ? '' : 'none');
    }

    // ----- Map -----
    this.updateMap(snap, data.call);

    // ----- Join corner -----
    const join = $('bc-join');
    if (data.join && s.phase !== 'finished') {
      const key = data.join.link;
      if (key !== this.joinKey) {
        this.joinKey = key;
        join.innerHTML = `${qrSvg(data.join.link, 'Scan to join the race')}<div><small>Scan to join</small><b>${esc(data.join.code)}</b></div>`;
      }
      setStyle(join, 'display', '');
    } else setStyle(join, 'display', 'none');

    // ----- Results -----
    this.updateResults(data);

    $('bc-auto').classList.toggle('on', data.pinned === null);
    setText($('bc-auto'), data.pinned === null ? 'Auto director ✓' : 'Auto director');
    setStyle($('bc-help'), 'opacity', now < this.helpUntil ? '1' : '0');
  }

  private renderTower(data: BroadcastData, order: CarVisual[], byId: Map<number, CarVisual>): void {
    const { snap } = data;
    const s = snap.session;
    const race = s.type === 'race';
    const rowsById = new Map(data.rows.map((r) => [r.id, r]));
    const now = performance.now();
    for (const car of order) {
      const before = this.prevPos.get(car.id);
      if (before !== undefined && car.position < before && s.phase === 'running') this.gained.set(car.id, now + 3500);
      this.prevPos.set(car.id, car.position);
    }
    // Practice and qualifying are ranked by best lap.
    const list = race ? order : [...order].sort((a, b) => (a.bestLap || 1e9) - (b.bestLap || 1e9));
    const fastest = Math.min(...order.map((c) => c.bestLap || Infinity));
    const top = list[0];
    const chase = race ? s.pursuit : undefined;
    setText($(this.el, 'bc-tower-mode'), chase ? 'Gap to target' : race ? (this.towerMode === 'interval' ? 'Interval' : 'Gap to leader') : 'Best lap');
    const rowsHtml = list.map((car, i) => {
      const r = rowsById.get(car.id);
      const caught = !!chase && !!car.pursuit?.out;
      let gap: string;
      if (chase && s.phase !== 'countdown' && s.phase !== 'idle') {
        // Pursuit: the time to the car each driver hunts; caught cars are out.
        gap = caught ? '' : chase.winner === car.id ? 'Winner'
          : car.pursuitGap ? `→ ${car.pursuitGap.time.toFixed(2)}s` : '';
      } else if (race && (s.phase === 'countdown' || s.phase === 'idle')) {
        // On the grid there are no gaps yet: show the starting order.
        gap = i === 0 ? 'Pole' : '';
      } else if (race) {
        if (i === 0) gap = car.finished ? 'Winner' : 'Leader';
        else gap = r ? gapText(this.towerMode === 'interval' ? r.interval : r.leaderGap, r.lapsDown) : '';
      } else {
        gap = !car.bestLap ? 'No time' : i === 0 ? formatTime(car.bestLap).replace(/^00:/, '') : `+${(car.bestLap - top.bestLap).toFixed(3)}`;
      }
      const status = caught ? '<em class="out">OUT</em>'
        : chase && car.finished ? ''
        : car.deslotted ? '<em class="out">OUT</em>'
        : car.inPit ? '<em class="pit">PIT</em>'
          : car.finished && race ? '<em class="fin">FIN</em>' : race ? pushTowerTag(car, s.pushToPass) : '';
      const purple = Number.isFinite(fastest) && car.bestLap > 0 && car.bestLap === fastest && race ? '<i class="fl" title="Fastest lap"></i>' : '';
      const up = (this.gained.get(car.id) ?? 0) > now ? '<span class="up">▲</span>' : '';
      const focused = data.call.carId === car.id || data.call.otherId === car.id;
      return `<div class="bc-row ${focused ? 'focus' : ''} ${data.pinned === car.id ? 'pinned' : ''}" data-car="${car.id}">
        <span class="p">${race ? car.position : i + 1}</span>
        <span class="c" style="background:${colorOf(car.colorIndex)}"></span>
        <span class="n">${esc(car.name)}${data.robots.has(car.id) ? '<small>AI</small>' : ''}</span>
        ${up}${purple}${status}
        ${towerSectorsHtml(car.sectors)}
        <span class="g">${esc(gap)}</span>
      </div>`;
    }).join('');
    if (rowsHtml !== this.rowsHtml) {
      this.rowsHtml = rowsHtml;
      $(this.el, 'bc-rows').innerHTML = rowsHtml;
    }
    void byId;
  }

  private cardHtml(car: CarVisual, data: BroadcastData, byId: Map<number, CarVisual>): string {
    const s = data.snap.session;
    const race = s.type === 'race';
    const chase = race ? s.pursuit : undefined;
    const lap = chase ? Math.min(chase.lapLimit, Math.max(1, chase.lap)) : Math.min(s.totalLaps || Infinity, Math.max(1, car.lap));
    const laps = chase ? chase.lapLimit : s.totalLaps;
    const design = CAR_DESIGNS[car.design ?? 0] ?? '';
    const other = data.call.otherId !== null ? byId.get(data.call.otherId) : undefined;
    const row = data.rows.find((r) => r.id === car.id);
    // Pursuit: who this car hunts and who hunts it, with the time gaps.
    const hunted = chase && car.pursuit && !car.pursuit.out ? byId.get(car.pursuit.target) : undefined;
    const hunter = chase && car.pursuit && !car.pursuit.out ? byId.get(car.pursuit.chaser) : undefined;
    const vs = chase
      ? `${hunted && hunted.id !== car.id ? `<div class="bc-vs"><span class="c" style="background:${colorOf(hunted.colorIndex)}"></span>Hunting ${esc(hunted.name)}${car.pursuitGap ? ` · ${car.pursuitGap.time.toFixed(2)} s` : ''}</div>` : ''}${hunter && hunter.id !== car.id && hunter.id !== hunted?.id ? `<div class="bc-vs"><span class="c" style="background:${colorOf(hunter.colorIndex)}"></span>Hunted by ${esc(hunter.name)}${hunter.pursuitGap ? ` · ${hunter.pursuitGap.time.toFixed(2)} s` : ''}</div>` : ''}`
      : other && race
      ? `<div class="bc-vs"><span class="c" style="background:${colorOf(other.colorIndex)}"></span>${esc(other.name)} <b>P${other.position}</b>${row?.interval !== null && row?.interval !== undefined ? ` · gap ${row.interval.toFixed(3)} s` : ''}</div>`
      : '';
    const bar = (v: number, cls: string) => `<span class="bc-meter ${cls}"><i style="width:${Math.round(Math.max(0, Math.min(1, v)) * 100)}%"></i></span>`;
    return `
      <div class="bc-card-pos" style="--team:${colorOf(car.colorIndex)}">${race ? `P${car.position}` : '•'}</div>
      <div class="bc-card-main">
        <div class="bc-card-name"><span class="c" style="background:${colorOf(car.colorIndex)}"></span>${esc(car.name)}<small>${esc(design)}</small></div>
        <div class="bc-card-stats">
          <span><small>Speed</small><b>${Math.round(car.speed * 3.6)}<em>km/h</em></b></span>
          ${race ? `<span><small>Lap</small><b>${lap}${laps ? `<em>/${laps}</em>` : ''}</b></span>` : ''}
          <span><small>Last</small><b>${car.lastLap ? car.lastLap.toFixed(3) : '–'}</b></span>
          <span><small>Best</small><b>${car.bestLap ? car.bestLap.toFixed(3) : '–'}</b></span>
          ${chase ? '' : `<span><small>Tyres</small>${bar(1 - car.wear, car.wear > 0.7 ? 'low' : '')}</span>
          <span><small>Fuel</small>${bar(car.fuel, car.fuel < 0.2 ? 'low' : '')}</span>`}
          ${race ? pushCardStat(car, s) : ''}
        </div>
        ${vs}
      </div>`;
  }

  private updateMap(snap: RaceSnapshot, call: DirectorCall): void {
    const track = this.track;
    const group = this.el.querySelector<SVGGElement>('#bc-map-dots');
    if (!track || !group) return;
    const r = Number(group.dataset.r) || 3;
    const seen = new Set<number>();
    const ns = 'http://www.w3.org/2000/svg';
    // Leaders drawn last so they sit on top.
    const cars = [...snap.cars].filter((c) => !c.ghost && !c.parked).sort((a, b) => b.position - a.position);
    // Re-stack the dots only when the running order changed: moving SVG
    // nodes every frame is far costlier than updating their attributes.
    const orderKey = cars.map((c) => c.id).join(',');
    const restack = orderKey !== this.mapOrder;
    this.mapOrder = orderKey;
    for (const car of cars) {
      seen.add(car.id);
      let dot = this.mapDots.get(car.id);
      if (!dot) {
        dot = document.createElementNS(ns, 'circle');
        this.mapDots.set(car.id, dot);
        group.appendChild(dot);
      } else if (restack || !dot.isConnected) group.appendChild(dot);
      const p = car.deslotted ? car.world : track.pointAt(car.s, car.lateral);
      const focused = call.carId === car.id || call.otherId === car.id;
      setAttr(dot, 'cx', p.x.toFixed(1));
      setAttr(dot, 'cy', p.z.toFixed(1));
      setAttr(dot, 'fill', colorOf(car.colorIndex));
      setAttr(dot, 'r', String(focused ? r * 1.6 : r));
      setAttr(dot, 'stroke', focused ? '#fff' : 'rgba(0,0,0,.6)');
      setAttr(dot, 'stroke-width', String(r * (focused ? 0.5 : 0.3)));
    }
    for (const [id, dot] of this.mapDots) {
      if (!seen.has(id)) { dot.remove(); this.mapDots.delete(id); }
    }
    // The safety car, when it is out.
    let sc = group.querySelector<SVGRectElement>('rect.sc');
    if (snap.safety.active) {
      if (!sc) {
        sc = document.createElementNS(ns, 'rect');
        sc.setAttribute('class', 'sc');
        sc.setAttribute('fill', '#ffd23b');
      }
      group.appendChild(sc);
      const p = track.pointAt(snap.safety.s, snap.safety.lateral);
      sc.setAttribute('x', (p.x - r).toFixed(1));
      sc.setAttribute('y', (p.z - r).toFixed(1));
      sc.setAttribute('width', String(r * 2));
      sc.setAttribute('height', String(r * 2));
    } else sc?.remove();
  }

  private updateResults(data: BroadcastData): void {
    const { snap } = data;
    const s = snap.session;
    const panel = this.el.querySelector<HTMLElement>('#bc-results')!;
    const wk = snap.weekend;
    const show = s.phase === 'finished' && !data.replay;
    this.el.classList.toggle('bc-finished', show);
    if (!show) {
      panel.style.display = 'none';
      this.resultsKey = '';
      return;
    }
    panel.style.display = '';
    const grid = wk.active && wk.stage === 'grid';
    const key = `${s.type}:${s.startTime}:${s.results.length}:${grid}:${data.awardsHtml ?? ''}`;
    if (key !== this.resultsKey) {
      this.resultsKey = key;
      panel.innerHTML = this.resultsHtml(s.results, s.type, grid, data.awardsHtml ?? '');
    }
    const ready = panel.querySelector<HTMLElement>('#bc-ready');
    if (ready && grid) {
      ready.textContent = wk.humanCarIds.length
        ? `${wk.readyCarIds.length}/${wk.humanCarIds.length} drivers READY on their phones${wk.autoIn !== null ? ` · lights in ${Math.ceil(wk.autoIn)} s` : ''}`
        : wk.autoIn !== null ? `Lights in ${Math.ceil(wk.autoIn)} s` : '';
    }
  }

  private resultsHtml(results: ResultRow[], type: string, grid: boolean, awards = ''): string {
    const race = type === 'race';
    const rows = [...results].sort((a, b) => a.position - b.position);
    const winner = rows[0];
    const fastest = Math.min(...rows.map((r) => r.bestLap || Infinity));
    const total = (r: ResultRow) => r.totalTime + r.penaltyTime;
    const gap = (r: ResultRow, i: number): string => {
      if (!race) return r.bestLap ? (i === 0 ? formatTime(r.bestLap) : `+${(r.bestLap - winner.bestLap).toFixed(3)}`) : 'No time';
      if (r.pursuit) return esc(pursuitResultText(r));
      if (i === 0) return r.finished ? formatTime(total(r)) : `${r.laps} laps`;
      if (!r.finished) return winner && r.laps < winner.laps ? `+${winner.laps - r.laps} lap${winner.laps - r.laps > 1 ? 's' : ''}` : 'DNF';
      if (r.laps < winner.laps) return `+${winner.laps - r.laps} lap${winner.laps - r.laps > 1 ? 's' : ''}`;
      return `+${(r.finishTime - winner.finishTime).toFixed(3)}`;
    };
    const podium = rows.slice(0, 3);
    const podiumOrder = [podium[1], podium[0], podium[2]].filter(Boolean);
    const title = race ? 'Race classification' : type === 'qualifying' ? (grid ? 'Starting grid' : 'Qualifying results') : 'Practice times';
    const buttons = grid
      ? `<button class="btn primary" data-bc="skip">Start the race now</button><button class="btn ghost" data-bc="lobby">Lobby</button>`
      : `<button class="btn primary" data-bc="race">Race again</button><button class="btn" data-bc="weekend">Race weekend</button><button class="btn ghost" data-bc="lobby">Back to lobby</button>`;
    return `
      <div class="bc-results-head"><small>${race ? 'Official result' : 'Session over'}</small><h2>${title}</h2></div>
      ${race && podium.length ? `<div class="bc-podium">${podiumOrder.map((r) => `
        <div class="bc-step p${r.position}">
          <div class="bc-step-car" style="background:${colorOf(r.colorIndex)}"></div>
          <b>${esc(r.name)}</b><span>${gap(r, rows.indexOf(r))}</span>
          <div class="bc-step-block">${r.position}</div>
        </div>`).join('')}</div>` : ''}
      ${race ? awards : ''}
      <table class="bc-table">
        <thead><tr><th>Pos</th><th></th><th>Driver</th>${race ? '<th>Laps</th><th>Time / gap</th><th>Pits</th>' : '<th>Best lap</th>'}<th>${race ? 'Best lap' : 'Laps'}</th></tr></thead>
        <tbody>${rows.map((r, i) => `
          <tr>
            <td>${r.position}</td>
            <td><span class="c" style="background:${colorOf(r.colorIndex)}"></span></td>
            <td>${esc(r.name)}${r.penaltyTime > 0 ? ` <em class="pen">+${r.penaltyTime.toFixed(0)}s</em>` : ''}</td>
            ${race ? `<td>${r.lapTimes.length}</td><td>${gap(r, i)}</td><td>${r.pitStops?.length ?? 0}</td>` : `<td>${gap(r, i)}</td>`}
            <td class="${race && r.bestLap && r.bestLap === fastest ? 'fl' : ''}">${race ? (r.bestLap ? r.bestLap.toFixed(3) : '–') : r.laps}</td>
          </tr>`).join('')}</tbody>
      </table>
      ${grid ? '<div class="bc-ready" id="bc-ready"></div>' : ''}
      <div class="bc-social" id="bc-social"></div>
      <div class="bc-results-actions">${buttons}</div>`;
  }
}

function $(root: HTMLElement, id: string): HTMLElement {
  return root.querySelector<HTMLElement>(`#${id}`)!;
}
