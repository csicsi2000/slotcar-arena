import './drive-hud.css';
import { gripZone } from '../core/Feel';
import {
  CAR_COLORS, CAR_DESIGNS, formatTime,
  type CameraMode, type GameEvent, type MapDefinition, type ResultRow,
  type SessionState, type SafetyCarState, type Theme, type WeekendStage,
} from '../core/types';
import { MapEditor } from './MapEditor';
import { CONTROLS } from './controls';
import { controllerCell, controlsCardRows, keyIcons, padIcons } from './ControlGlyphs';
import {
  DEFAULT_SETUP, PUSH_TO_PASS_OPTIONS, RACE_LENGTH_OPTIONS, RACE_MODE_OPTIONS, setupFactors,
  type CarSetup, type PushToPass, type RaceMode,
} from '../core/types';
import { PushToPassHud, pushTowerTag, type PushHudInfo } from './PushToPassHud';
import { PlayerTwoHud, ReplayBar, type ModalApi } from './Panels';
import { PitQteDial } from './PitQteDial';
import { CarPreview } from '../render/CarPreview';
import type { Cosmetics, CosmeticSlot } from '../core/Cosmetics';
import { bindCosmeticsPicker } from './CosmeticsPicker';
import { mapLengthLabel, mapPreviewSvg } from './MapThumb';
import { bindStatsTabs, resultTabs, statsTabsHtml } from './ResultsStats';
import { BroadcastHud } from './BroadcastHud';
import { PursuitHud, type PursuitHudData } from './PursuitHud';
import { qrSvg } from './qr';
import { LiftCoachPanel } from './LiftCoach';
import { lapSectorsHtml, MedalBanner, medalCountHtml, sectorChipsHtml, thumbWithMedal } from './ProgressUi';
import { bestMedal, loadMedalBook, medalCounts } from '../game/Medals';
import type { SectorTimes } from '../game/Sectors';
import { DESLOT_PENALTY_MAX, DESLOT_PENALTY_MIN, PHYSICS } from '../physics/CarPhysics';

/** Who this browser is in the session: alone, running the room, or a guest in it. */
export type NetRole = 'solo' | 'host' | 'guest';


/** What the magnet and gearing sliders do — shown in the menu's (i) tips. */
const MAGNET_TIP = 'How hard the magnet under the car pulls it into the slot. '
  + 'Strong: up to 14% more corner grip, so you can carry more speed through bends before sliding off — '
  + 'but it drags on the rails: about 3% less top speed and 10% faster tyre wear. '
  + 'Loose: the opposite — less grip, a touch more top speed, tyres last longer.';
const GEAR_TIP = 'The gear ratio between motor and wheels. '
  + 'Short: up to 13% harder acceleration out of corners, but about 5% lower top speed. '
  + 'Long: slower to pick up speed, faster at the end of the straights. '
  + 'Short suits twisty tracks, long suits tracks with long straights.';

type SetupKey = keyof CarSetup;

/** The bonuses and penalties one slider gives at a position (0..1), measured
 * against the balanced default with the other slider left where it is
 * balanced, so each slider shows only its own effect. */
function setupEffects(key: SetupKey, value: number): { label: string; pct: number; good: boolean }[] {
  const base = setupFactors(DEFAULT_SETUP);
  const f = setupFactors({ ...DEFAULT_SETUP, [key]: value });
  const pct = (a: number, b: number) => (a / b - 1) * 100;
  const rows = key === 'magnet'
    ? [
      { label: 'corner grip', pct: pct(f.grip, base.grip), higherIsGood: true },
      { label: 'top speed', pct: pct(f.topSpeed, base.topSpeed), higherIsGood: true },
      { label: 'tyre wear', pct: pct(f.wear, base.wear), higherIsGood: false },
    ]
    : [
      { label: 'acceleration', pct: pct(f.accel, base.accel), higherIsGood: true },
      { label: 'top speed', pct: pct(f.topSpeed, base.topSpeed), higherIsGood: true },
    ];
  return rows
    .filter((r) => Math.abs(r.pct) >= 0.05)
    .map((r) => ({ label: r.label, pct: r.pct, good: (r.pct > 0) === r.higherIsGood }));
}

/** The bubble over a setup slider's thumb: its current bonuses and penalties. */
function setupTipHtml(key: SetupKey, value: number): string {
  const rows = setupEffects(key, value);
  if (!rows.length) return '<span class="tip-even">Balanced — no bonus, no penalty</span>';
  // Bonuses first, then penalties.
  rows.sort((a, b) => Number(b.good) - Number(a.good));
  return rows.map((r) => {
    const sign = r.pct > 0 ? '+' : '−';
    return `<span class="${r.good ? 'tip-good' : 'tip-bad'}">${sign}${Math.abs(r.pct).toFixed(1)}% ${r.label}</span>`;
  }).join('');
}

/** Plain-text version of the same, for the slider's title and screen readers. */
function setupTipText(key: SetupKey, value: number): string {
  const rows = setupEffects(key, value);
  if (!rows.length) return 'Balanced: no bonus, no penalty';
  return rows.map((r) => `${r.pct > 0 ? '+' : '-'}${Math.abs(r.pct).toFixed(1)}% ${r.label}`).join(', ');
}

/** A setup slider with a live effects bubble above its thumb. */
function setupSlider(key: SetupKey, id: string, value: number, locked: string): string {
  const v = Math.round(value * 100);
  const text = setupTipText(key, value);
  return `<span class="setup-slider" style="--p:${v / 100}">`
    + `<input type="range" min="0" max="100" step="5" id="${id}" data-setup="${key}" value="${v}" `
    + `title="${esc(text)}" aria-valuetext="${esc(text)}" ${locked} />`
    + `<span class="slider-tip" aria-hidden="true">${setupTipHtml(key, value)}</span></span>`;
}

/** Refresh a setup slider's bubble while it is being dragged. */
function updateSetupTip(input: HTMLInputElement): void {
  const key = input.dataset.setup as SetupKey;
  const value = Number(input.value) / 100;
  const wrap = input.parentElement;
  if (!wrap) return;
  wrap.style.setProperty('--p', String(value));
  const tip = wrap.querySelector('.slider-tip');
  if (tip) tip.innerHTML = setupTipHtml(key, value);
  const text = setupTipText(key, value);
  input.title = text;
  input.setAttribute('aria-valuetext', text);
}

/** A small (i) button whose explanation opens on hover, focus or tap. */
function infoTip(text: string): string {
  return `<button type="button" class="info-tip" aria-label="${esc(text)}" data-tip="${esc(text)}">i</button>`;
}

export interface MenuData {
  maps: MapDefinition[];
  customMaps: MapDefinition[];
  activeMapId: string;
  playerName: string;
  /** The saved car setup: paint and body style. */
  colorIndex: number;
  design: number;
  /** Unlocked looks and horn, and the racer-card rows to pick them. */
  cosmetics?: Cosmetics;
  cosmeticsHtml?: string;
  netStatus: string;
  role: NetRole;
  /** Human drivers on this grid: you first, then connected peers (host view) or the host (guest view). */
  players: { name: string; carId: number; colorIndex: number; isLocal: boolean; isHost: boolean; ready?: boolean }[];
  /** Online lobby: guests press READY in the menu before the host starts a session. */
  lobby: { youReady: boolean; readyCount: number; guests: number } | null;
  isMultiplayer: boolean;
  aiCount: number;
  difficulty: string;
  soundEnabled: boolean;
  safetyCarEnabled: boolean;
  /** True while the current session is a test drive of an editor draft. */
  testingCustom: boolean;
  setup: CarSetup;
  /** Guest in a room: the host's setup applies to every car, so it is shown read-only. */
  setupLocked: boolean;
  /** Online: every car runs the host's magnet and gearing (else each driver tunes their own). */
  sharedSetup: boolean;
  /** The circuit loaded now — for a guest, the host's pick. */
  activeMap: MapDefinition;
  /** Race distance id (RACE_LENGTH_OPTIONS). */
  raceLength: string;
  /** Race format (RACE_MODE_OPTIONS). */
  raceMode: RaceMode;
  /** Push-to-pass race option (PUSH_TO_PASS_OPTIONS). Older callers omit it. */
  pushToPass?: PushToPass;
  /** Cars may knock the car ahead out of the slot from behind. */
  rearKnockOff?: boolean;
  /** Seconds added for each deslot. */
  deslotPenalty?: number;
  splitScreen: boolean;
  /** The browser offers to install the game as an app. */
  canInstall: boolean;
  /** A new build is installed and waiting for a reload. */
  updateReady?: boolean;
  /** Guest: the host's circuit is custom and not in our library yet. */
  canSaveTrack: boolean;
  /** The selected circuit is one of this player's saved tracks: offer to edit it. */
  canEditTrack?: boolean;
  /** The selected circuit is built in: offer to edit a copy of it. */
  canCopyTrack?: boolean;
  /** A running championship: its name and progress. */
  championship: { name: string; round: number; rounds: number } | null;
  /** A session the player started is paused behind the menu and can carry on. */
  canResume: boolean;
  /** Party mode: the host runs the room on a big screen without a car of its own. */
  party: PartyInfo | null;
}

/** The party lobby's room: the code and link once PeerJS has opened it. */
export interface PartyInfo {
  code: string | null;
  link: string | null;
  /** Opening the room failed — the lobby offers a retry. */
  error: string | null;
  /** The page runs on localhost, so phones cannot open the link. */
  localOnly: boolean;
  /** Names of people watching on their own screen. */
  spectators: string[];
}

export interface HUDData {
  mapName: string;
  theme: Theme;
  session: SessionState;
  safety: SafetyCarState;
  speed: number;
  maxSpeed: number;
  /** Share of the grip in use: 1 = the slide threshold. */
  gripLoad: number;
  /** The boost for a clean corner exit is pulling. */
  cleanExit: boolean;
  /** Two players share this screen: player 1 has the top half. */
  split?: boolean;
  /** Local car's slipstream (0..1) and bump-draft tandem (0..1). */
  draft: number;
  tandem: number;
  /** Local car under the safety car: its role and place in the queue, and
   * its tyre temperature (0 cold … 1 warm). */
  scRole?: 'delta' | 'train' | 'wave' | 'restart';
  scPlace?: number;
  tyreTemp?: number;
  cornerLimit: number;
  lap: number;
  totalLaps: number;
  bestLap: number;
  /** The local car's previous lap (0 before the first one is complete). */
  lastLap: number;
  position: number;
  carCount: number;
  lane: number;
  inPit: boolean;
  deslotted: boolean;
  penalties: number;
  wear: number;
  fuel: number;
  pitRequest: boolean;
  pitTimer: number;
  /** Joker-lap race: whether the local car still owes its stop ('todo') or
   * has served it ('done'); null in a classic race. */
  joker: 'todo' | 'done' | null;
  /** Pursuit race: the chase as the local driver sees it (null otherwise). */
  pursuit?: PursuitHudData | null;
  /** Which box line the car is on (1 or 2), 0 outside the box lane. */
  pitLine: number;
  /** In the box lane before the branch onto the second box line. */
  pitLineHint: boolean;
  localName: string;
  isHost: boolean;
  role: NetRole;
  /** True while the local driver sits a race out (missed the READY call). */
  spectating: boolean;
  soundEnabled: boolean;
  netStatus: string;
  cameraMode: CameraMode;
  /** True while this session test-drives an editor draft (shows "Back to editor"). */
  testingCustom: boolean;
  /** Distance/direction of the next marker ahead, for the "see ahead" HUD chip. */
  nextLaneChange: { distance: number; dir: -1 | 0 | 1 } | null;
  gamepadConnected: boolean;
  /** True while the local driver is serving a jump-start demotion at the lights. */
  jumpStart: boolean;
  events: GameEvent[];
  /** Race-weekend progress; `ready` is non-null while the READY gate is open. */
  weekend: {
    active: boolean;
    stage: WeekendStage | null;
    ready: {
      youReady: boolean;
      readyCount: number;
      humans: number;
      autoIn: number | null;
    } | null;
  };
  standings: {
    id: number; name: string; colorIndex: number; position: number; lap: number;
    bestLap: number; lastLap: number; prefix: string; ping?: number;
    /** Race: interval to the car ahead ("+0.532", "+1 LAP", "Leader");
     * practice/qualifying: best-lap gap to the fastest. */
    gap?: string;
    /** Joker race only: the car has served its joker. */
    jokerDone?: boolean;
    /** Pursuit only: the car has been caught. */
    out?: boolean;
    /** Push-to-pass race: boost / DRS working now, DRS earned for the zone ahead. */
    push?: 'boost' | 'drs';
    drsArmed?: boolean;
  }[];
  /** Time trial: lap time against the ghost (negative = ahead), and the
   * latest sector against the ghost's same sector. */
  timeTrial: { delta: number | null; vs: string; sector?: { sector: number; delta: number } | null } | null;
  /** The local car's sector splits (purple / green / yellow). */
  sectors?: SectorTimes;
  /** Push-to-pass race: the boost meter or DRS state (null/absent otherwise). */
  push?: PushHudInfo | null;
}

/** Extra content for the results modal. */
export interface ResultsExtra {
  /** HTML shown under the results table (championship standings). */
  html?: string;
  /** Extra buttons, emitted as actions. */
  buttons?: { action: string; label: string; primary?: boolean }[];
  /** Hide the default "Race again" / next-session button (guests). */
  hideNext?: boolean;
}

function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** A selector that finds the same menu control again after a rebuild. */
function focusSelector(el: HTMLElement): string | null {
  if (el.id) return `#${CSS.escape(el.id)}`;
  for (const attr of ['data-menu', 'data-color', 'data-design', 'data-map', 'data-value']) {
    const v = el.getAttribute(attr);
    if (v !== null) return `[${attr}="${CSS.escape(v)}"]`;
  }
  return null;
}

function hex(n: number): string {
  return '#' + n.toString(16).padStart(6, '0');
}

/** Ready-gate status carried into the results modal on the weekend's grid stage. */
export interface WeekendReadyInfo {
  readyCount: number;
  humans: number;
  youReady: boolean;
  autoIn: number | null;
}

/** All DOM overlays: menu, HUD, modals and toasts. */

/** DOM writes only when the value changed: the HUD updates every frame,
 * and most of it changes a few times a second at most. */
function setText(el: HTMLElement | null | undefined, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}
function setStyle(el: HTMLElement | null | undefined, prop: 'display' | 'width' | 'color' | 'background' | 'top' | 'bottom', value: string): void {
  if (el && el.style[prop] !== value) el.style[prop] = value;
}
/** The interface-size zoom (Settings.uiScale) in force. */
function uiZoom(): number {
  if (!document.documentElement.classList.contains('ui-scaled')) return 1;
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
}
function setClass(el: HTMLElement | null | undefined, name: string): void {
  if (el && el.className !== name) el.className = name;
}

export class UI {
  private root: HTMLElement;
  private emit: (action: string, payload?: any) => any;
  private hud: HTMLElement;
  private toastHost: HTMLElement;
  private modalHost: HTMLElement;
  private menu: HTMLElement | null = null;
  private editor: MapEditor | null = null;
  private toastEls = new Map<number, HTMLElement>();
  private netLog = '';
  private netPeers = 0;
  throttleValue = 0;
  /** 'press' = full power while touched; 'slide' = analog by height. */
  private throttleMode: 'press' | 'slide' = 'press';
  laneChangeHeld = false;
  hornHeld = false;
  private throttleTrack: HTMLElement | null = null;
  private throttleFill: HTMLElement | null = null;
  private throttleKnob: HTMLElement | null = null;
  private mobileFill: HTMLElement | null = null;
  private mobileValue: HTMLElement | null = null;
  private pedalPointer: number | null = null;
  private throttlePointer: number | null = null;
  private appliedThrottle = 0;
  private rotationLocked = false;
  /** The garage turntable in the menu, kept for the whole game. */
  private carPreview = new CarPreview();
  readonly replayBar: ReplayBar;
  readonly p2Hud: PlayerTwoHud;
  /** Pit-crew quick-time dials, one per local driver. */
  readonly pitQteDials: PitQteDial[];
  /** Party mode's TV graphics on the host's big screen. */
  readonly broadcast: BroadcastHud;
  /** Pursuit race: the chase readout in the race panel and its banner. */
  readonly pursuitHud: PursuitHud;
  /** Party host: the broadcast graphics replace the driving HUD. */
  private broadcastMode = false;
  /** Push-to-pass meter and BOOST hold buttons. */
  readonly push: PushToPassHud;
  /** Time trial: the speed-trace coach shown after each lap. */
  readonly coach: LiftCoachPanel;
  /** Medal-unlock celebration over the HUD. */
  readonly medalBanner: MedalBanner;
  private sectorsHtml = '';

  constructor(root: HTMLElement, emit: (action: string, payload?: any) => any) {
    this.root = root;
    this.emit = emit;
    this.toastHost = document.createElement('div');
    this.toastHost.className = 'toasts';
    // Race messages ("Fuel critical", "BOX, BOX!") should reach a screen
    // reader without stealing focus from the game.
    this.toastHost.setAttribute('role', 'status');
    this.toastHost.setAttribute('aria-live', 'polite');
    this.toastHost.setAttribute('aria-atomic', 'false');
    this.modalHost = document.createElement('div');
    this.hud = document.createElement('div');
    this.hud.className = 'hud';
    this.hud.style.display = 'none';
    this.hud.innerHTML = `
      <div class="race-panel" id="hud-race-panel">
        <div class="rp-head">
          <span class="label" id="hud-session">Practice</span>
          <b class="clock" id="hud-clock">00:00.000</b>
        </div>
        <div class="weekend-chips" id="hud-weekend" style="display:none">
          <span data-stage="practice">Practice</span><span data-stage="qualifying">Qualifying</span><span data-stage="grid">Grid</span><span data-stage="race">Race</span>
        </div>
        <div class="rp-main">
          <div class="lap-big" id="hud-lap-big" style="display:none"></div>
          <div class="rp-pos" id="hud-pos-big"></div>
        </div>
        <div class="sub" id="hud-sub">—</div>
        <div class="delta" id="hud-delta" style="display:none"></div>
        <div class="rp-times">
          <div class="rp-row rp-current"><span>This lap</span><b id="hud-cur-lap">--:--.---</b></div>
          <div class="rp-row"><span>Last lap</span><b id="hud-last-lap">--:--.---</b></div>
          <div class="rp-row rp-best"><span>Best lap</span><b id="hud-best">--:--.---</b></div>
        </div>
        <div class="rp-sectors" id="hud-sectors" aria-label="Sector times"></div>
      </div>
      <div class="hud-top">
        <div class="hud-top-right">
          <div class="hud-chip role-chip" id="hud-role-chip"><div class="small" id="hud-role-label">Network</div><div class="big" id="hud-net" style="font-size:14px">Offline</div></div>
          <button class="btn small host-only" data-hud="invite" title="Invite another driver — they can join while the race is running">Invite</button>
          <button class="btn small" data-hud="camera">View: Follow</button>
          <button class="btn small" data-hud="edit-track" style="display:none">Back to editor</button>
          <button class="btn small session-toggle" data-hud="session-toggle" aria-expanded="false" title="Practice, qualifying, race and skip">Session</button>
          <button class="btn small session-control" data-hud="safety">Safety Car</button>
          <button class="btn small session-control" data-hud="practice">Practice</button>
          <button class="btn small session-control" data-hud="qualifying">Qualify</button>
          <button class="btn small primary session-control" data-hud="race">Race</button>
          <button class="btn small session-control" data-hud="skip">Skip</button>
          <button class="btn small" data-hud="laptimes">Lap Times</button>
          <button class="btn small" data-hud="controls">Controls</button>
          <button class="btn small" data-hud="sound">Sound</button>
          <button class="btn small ghost" data-hud="menu">Menu</button>
        </div>
      </div>
      <div class="grip-gauge" id="hud-grip" style="display:none" role="meter" aria-label="Grip in use" aria-valuemin="0" aria-valuemax="100">
        <div class="gg-track"><i class="gg-fill" id="hud-grip-fill"></i><i class="gg-mark"></i></div>
        <span id="hud-grip-label">GRIP</span>
      </div>
      <div class="driver-controls">
        <div class="controls-card" id="hud-controls-card">
          <button class="btn small ghost" data-hud="controls">Controls ?</button>
          ${controlsCardRows(CONTROLS)}
          <div class="ctrl-pad" id="ctrl-pad">⌨ Keyboard + mouse</div>
        </div>
        <div class="throttle" id="throttle">
          <div class="throttle-track" id="throttle-track">
            <div class="throttle-fill" id="throttle-fill"></div>
            <div class="throttle-knob" id="throttle-knob"></div>
          </div>
          <div class="throttle-caption">THROTTLE · drag<span class="glyphs">${padIcons(['RT'])}</span></div>
        </div>
        <div class="hold-buttons">
          <button class="lane-button lane-hold" id="hud-lane-button" data-hud="lanechange">LANE<br />CHANGE<small>hold<span class="glyphs">${keyIcons(['Space'])}${padIcons(['A'])}</span></small></button>
          <button class="horn-button horn-hold" data-hud="horn">HORN<small><span class="glyphs">${keyIcons(['E'])}${padIcons(['X'])}</span></small></button>
        </div>
      </div>
      <div class="mobile-controls" id="mobile-controls">
        <div class="mobile-pedal" id="mobile-pedal" aria-label="Throttle — press and slide up">
          <div class="mobile-pedal-fill" id="mobile-pedal-fill"></div>
          <div class="mobile-pedal-label">THROTTLE</div>
          <div class="mobile-pedal-value" id="mobile-pedal-value">0%</div>
        </div>
        <div class="mobile-actions">
          <button class="mobile-follow" id="mobile-follow" data-hud="camera">FOLLOW VIEW</button>
          <div class="mobile-zoom" aria-label="Camera zoom">
            <button class="zoom-btn" data-hud="zoom-out" aria-label="Zoom out">−</button>
            <span>ZOOM</span>
            <button class="zoom-btn" data-hud="zoom-in" aria-label="Zoom in">+</button>
          </div>
          <button class="mobile-lane lane-hold" id="mobile-lane" data-hud="lanechange">LANE<br />CHANGE<small>hold</small></button>
          <div class="mobile-small-row">
            <button class="mobile-small horn-hold" data-hud="horn">HORN</button>
            <button class="mobile-small" data-hud="menu">MENU</button>
          </div>
        </div>
      </div>
      <div class="countdown" id="hud-countdown" style="display:none" role="status" aria-live="assertive"></div>
      <div class="start-lights" id="hud-start-lights" style="display:none" aria-hidden="true">
        <div class="light-pod"><span class="lens"></span></div>
        <div class="light-pod"><span class="lens"></span></div>
        <div class="light-pod"><span class="lens"></span></div>
        <div class="light-pod"><span class="lens"></span></div>
        <div class="light-pod"><span class="lens"></span></div>
      </div>
      <div class="reaction-board" id="hud-reactions" style="display:none" aria-live="polite"></div>
      <div class="ready-bar" id="hud-ready" style="display:none">
        <span class="ready-count" id="hud-ready-count">0/1 READY</span>
        <button class="btn primary" id="hud-ready-btn" data-hud="ready">READY</button>
        <span class="ready-auto" id="hud-ready-auto"></span>
      </div>
      <div class="safety-banner" id="hud-safety-banner" style="display:none" role="status" aria-live="assertive">Safety Car — no overtaking</div>
      <div class="consumables" id="hud-consumables">
        <div class="consumable" id="hud-fuel-card">
          <div class="consumable-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M4 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16"/><path d="M3 21h12"/><path d="M6 8h6"/><path d="M14 8h3a2 2 0 0 1 2 2v6a2 2 0 0 0 4 0v-5"/><path d="M19 10l2 2-2 2"/></svg>
          </div>
          <div class="consumable-info">
            <div class="consumable-label">FUEL</div>
            <div class="consumable-value" id="hud-fuel">100%</div>
            <div class="consumable-bar"><div id="hud-fuel-bar"></div></div>
          </div>
        </div>
        <div class="consumable" id="hud-tyre-card">
          <div class="consumable-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.5"/><path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4M6 6l2.8 2.8M15.2 15.2L18 18M18 6l-2.8 2.8M8.8 15.2L6 18"/></svg>
          </div>
          <div class="consumable-info">
            <div class="consumable-label">TYRES</div>
            <div class="consumable-value" id="hud-tyres">100%</div>
            <div class="consumable-bar"><div id="hud-tyre-bar"></div></div>
          </div>
        </div>
        <div class="consumable joker" id="hud-joker-card" style="display:none">
          <div class="consumable-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M5 21V4"/><path d="M5 4h12l-2.5 4L17 12H5"/></svg>
          </div>
          <div class="consumable-info">
            <div class="consumable-label">JOKER LAP</div>
            <div class="consumable-value" id="hud-joker">1 PIT TO GO</div>
            <div class="consumable-bar"><div id="hud-joker-bar"></div></div>
          </div>
        </div>
      </div>
      <div class="pit-alert" id="hud-pit-alert" style="display:none" role="status" aria-live="assertive">
        <span class="pit-alert-flag" aria-hidden="true">⚑</span>
        <span class="pit-alert-text"><strong>BOX, BOX!</strong><span id="hud-pit-alert-detail">Pit this lap</span></span>
      </div>
      <div class="pit-alert jump-alert" id="hud-jump-alert" style="display:none" role="alert" aria-live="assertive">
        <span class="pit-alert-flag" aria-hidden="true">🚥</span>
        <span class="pit-alert-text"><strong>JUMP START!</strong><span id="hud-jump-detail">You moved before lights out — you've been sent to the back of the grid. Hold on until the lights go out.</span></span>
      </div>
      <div class="speed-card">
        <div class="draft-badge" id="hud-draft"></div>
        <div class="speed" id="hud-speed">0</div>
        <div class="unit">KM/H</div>
        <div class="speed-bar"><div id="hud-speed-bar"></div></div>
        <div class="row"><span>Lane</span><b id="hud-lane">1</b></div>
        <div class="pit-status" id="hud-pit"></div>
        <div class="row"><span>Next change</span><b id="hud-next-change">—</b></div>
        <div class="corner-warn" id="hud-corner"></div>
        <div class="deslot-warn" id="hud-deslot"></div>
      </div>
      <div class="standings">
        <h4>Live Standings</h4>
        <div id="hud-standings"></div>
      </div>`;
    this.hud.querySelectorAll<HTMLButtonElement>('[data-hud]').forEach((btn) => {
      btn.onclick = () => {
        const action = btn.dataset.hud!;
        if (action === 'camera') this.emit('camera');
        else if (action === 'menu') this.emit('open-menu');
        else if (action === 'lanechange' || action === 'horn') return; // handled by hold pointers
        else if (action === 'session-toggle') this.setSessionOpen(!this.hud.classList.contains('session-open'));
        else {
          if (btn.classList.contains('session-control')) this.setSessionOpen(false);
          this.emit(action);
        }
      };
    });
    const rotate = document.createElement('div');
    rotate.className = 'rotate-overlay';
    rotate.innerHTML = `
      <div class="rotate-card">
        <div class="rotate-icon">▭</div>
        <h2>Turn your device sideways</h2>
        <p>SlotCar Arena needs landscape so the whole circuit and the controls fit on screen.</p>
        <div class="rotate-hint">↻ &nbsp; Rotate to play</div>
      </div>`;
    root.append(this.hud, this.toastHost, this.modalHost, rotate);
    this.replayBar = new ReplayBar(root, emit);
    this.p2Hud = new PlayerTwoHud(root);
    this.pitQteDials = [new PitQteDial(this.hud), new PitQteDial(root, 'p2')];
    this.broadcast = new BroadcastHud(root, emit);
    this.push = new PushToPassHud(this.hud);
    this.coach = new LiftCoachPanel(this.hud);
    this.medalBanner = new MedalBanner(this.hud);
    const racePanel = this.hud.querySelector<HTMLElement>('#hud-race-panel')!;
    this.pursuitHud = new PursuitHud(racePanel, this.hud, racePanel.querySelector('.rp-times'));
    this.bindDriverControls();
    this.setupMobileMode();
    this.setupOrientation();
  }

  /** Touch devices are landscape-only; portrait simply has no room to play. */
  private setupOrientation(): void {
    // Only a genuinely touch-first device needs the landscape lock. A laptop
    // with a touchscreen still has a keyboard/mouse and must not be frozen
    // just because its window happens to be portrait.
    const touch = window.matchMedia('(pointer: coarse)').matches;
    const portrait = window.matchMedia('(orientation: portrait)');
    const apply = () => {
      this.rotationLocked = touch && portrait.matches;
      document.documentElement.classList.toggle('rotate-device', this.rotationLocked);
    };
    apply();
    portrait.addEventListener?.('change', apply);
    window.addEventListener('resize', apply);
    window.addEventListener('orientationchange', apply);
  }

  get isRotationLocked(): boolean {
    return this.rotationLocked;
  }

  /** Show the touch UI on phones/tablets (or when forced with ?mobile=1). */
  private setupMobileMode(): void {
    const query = window.matchMedia('(pointer: coarse), (max-width: 860px)');
    const forced = new URLSearchParams(window.location.search).has('mobile');
    const apply = () => document.documentElement.classList.toggle('mobile-ui', forced || query.matches);
    apply();
    if (query.addEventListener) query.addEventListener('change', apply);
    else query.addListener?.(apply);
  }

  private setSessionOpen(open: boolean): void {
    this.hud.classList.toggle('session-open', open);
    this.hudAll<HTMLElement>('[data-hud="session-toggle"]')[0]?.setAttribute('aria-expanded', String(open));
  }

  /** Desktop: show the on-screen throttle lever and horn (off by default). */
  setScreenControls(on: boolean): void {
    this.hud.classList.toggle('screen-controls', on);
  }

  private lastMoved = -Infinity;

  /** Clear the view while the car is being driven: the session buttons fold
   * into one, and the controls card goes once a lap has been driven. */
  private updateDriving(data: HUDData): void {
    const { phase, type } = data.session;
    const live = phase === 'running' || phase === 'countdown';
    const now = performance.now();
    if (data.speed > 2 || data.deslotted) this.lastMoved = now;
    const driving = live && !data.spectating && (type !== 'practice' || now - this.lastMoved < 4000);
    this.hud.classList.toggle('driving', driving);
    this.hud.classList.toggle('split', !!data.split);
    if (!driving) this.setSessionOpen(false);
    if (data.lap >= 2) this.hud.classList.add('knows-controls');
  }

  /** The bar by the car: how much of its grip the driver is using. */
  private updateGripGauge(data: HUDData): void {
    const gauge = this.hudById('hud-grip');
    if (!gauge) return;
    const on = this.hud.classList.contains('driving') && !data.deslotted && !data.inPit;
    setStyle(gauge, 'display', on ? '' : 'none');
    if (!on) return;
    const { slideRatio, deslotRatio } = PHYSICS;
    // The slide threshold sits at 70% of the bar; the rest is borrowed time.
    const fill = data.gripLoad <= slideRatio ? (data.gripLoad / slideRatio) * 70
      : 70 + Math.min(1, (data.gripLoad - slideRatio) / (deslotRatio - slideRatio)) * 30;
    const zone = gripZone(data.gripLoad, slideRatio, deslotRatio);
    const exit = data.cleanExit && (zone === 'easy' || zone === 'sweet');
    setClass(gauge, `grip-gauge ${exit ? 'exit' : zone}`);
    setStyle(this.hudById('hud-grip-fill')!, 'width', `${fill.toFixed(1)}%`);
    setText(this.hudById('hud-grip-label')!, zone === 'danger' ? 'LIFT!' : zone === 'slide' ? 'SLIDING' : exit ? 'CLEAN EXIT' : 'GRIP');
    gauge.setAttribute('aria-valuenow', String(Math.round(fill)));
  }

  private bindDriverControls(): void {
    const track = this.hud.querySelector<HTMLElement>('#throttle-track');
    this.throttleTrack = track;
    this.throttleFill = this.hud.querySelector<HTMLElement>('#throttle-fill');
    this.throttleKnob = this.hud.querySelector<HTMLElement>('#throttle-knob');
    if (!track) return;

    const setFromPointer = (clientY: number) => {
      const rect = track.getBoundingClientRect();
      this.throttleValue = this.throttleMode === 'press'
        ? 1 : Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height));
      this.paintThrottle();
    };
    track.addEventListener('pointerdown', (e) => {
      if (this.throttlePointer !== null) return;
      e.preventDefault();
      e.stopPropagation();
      try { track.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      this.throttlePointer = e.pointerId;
      setFromPointer(e.clientY);
    });
    track.addEventListener('pointermove', (e) => {
      if (this.throttlePointer !== e.pointerId) return;
      setFromPointer(e.clientY);
    });
    const release = (e: PointerEvent) => {
      if (this.throttlePointer !== e.pointerId) return;
      this.throttlePointer = null;
      this.throttleValue = 0;
      this.paintThrottle();
    };
    track.addEventListener('pointerup', release);
    track.addEventListener('pointercancel', release);
    track.addEventListener('lostpointercapture', release);

    // Every hold button (desktop + touch) feeds the same input state. Each
    // button tracks its own pointer so a second finger cannot release a hold
    // started by the first.
    this.hud.querySelectorAll<HTMLElement>('.lane-hold').forEach((btn) => {
      let pointer: number | null = null;
      const down = (e: PointerEvent) => {
        if (pointer !== null) return;
        e.preventDefault();
        e.stopPropagation();
        try { btn.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
        pointer = e.pointerId;
        this.laneChangeHeld = true;
        btn.classList.add('active');
      };
      const up = (e: PointerEvent) => {
        if (pointer !== e.pointerId) return;
        pointer = null;
        this.laneChangeHeld = false;
        btn.classList.remove('active');
      };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('lostpointercapture', up);
    });

    // Horn buttons (desktop + touch): held, like the lane change.
    this.hud.querySelectorAll<HTMLElement>('.horn-hold').forEach((btn) => {
      let pointer: number | null = null;
      const down = (e: PointerEvent) => {
        if (pointer !== null) return;
        e.preventDefault();
        e.stopPropagation();
        try { btn.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
        pointer = e.pointerId;
        this.hornHeld = true;
        btn.classList.add('active');
      };
      const up = (e: PointerEvent) => {
        if (pointer !== e.pointerId) return;
        pointer = null;
        this.hornHeld = false;
        btn.classList.remove('active');
      };
      btn.addEventListener('pointerdown', down);
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
      btn.addEventListener('lostpointercapture', up);
    });

    // Larger touch throttle: press anywhere on the pedal and slide for analog power.
    const pedal = this.hud.querySelector<HTMLElement>('#mobile-pedal');
    this.mobileFill = this.hud.querySelector<HTMLElement>('#mobile-pedal-fill');
    this.mobileValue = this.hud.querySelector<HTMLElement>('#mobile-pedal-value');
    if (!pedal) return;
    const setPedal = (clientY: number) => {
      const rect = pedal.getBoundingClientRect();
      this.throttleValue = this.throttleMode === 'press'
        ? 1 : Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height));
      this.paintThrottle();
    };
    pedal.addEventListener('pointerdown', (e) => {
      if (this.pedalPointer !== null) return;
      e.preventDefault();
      e.stopPropagation();
      try { pedal.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      this.pedalPointer = e.pointerId;
      setPedal(e.clientY);
    });
    pedal.addEventListener('pointermove', (e) => {
      if (this.pedalPointer !== e.pointerId) return;
      e.preventDefault();
      setPedal(e.clientY);
    });
    const pedalRelease = (e: PointerEvent) => {
      if (this.pedalPointer !== e.pointerId) return;
      this.pedalPointer = null;
      this.throttleValue = 0;
      this.paintThrottle();
    };
    pedal.addEventListener('pointerup', pedalRelease);
    pedal.addEventListener('pointercancel', pedalRelease);
    pedal.addEventListener('lostpointercapture', pedalRelease);
  }

  /** Switch the on-screen throttle between press (on/off) and slide (analog). */
  setThrottleMode(mode: 'press' | 'slide'): void {
    this.throttleMode = mode;
    const pedal = this.hud.querySelector<HTMLElement>('#mobile-pedal');
    pedal?.setAttribute('aria-label', mode === 'press' ? 'Throttle — hold for full power' : 'Throttle — press and slide up');
    const caption = this.hud.querySelector<HTMLElement>('.throttle-caption');
    if (caption) caption.innerHTML = `THROTTLE · ${mode === 'press' ? 'hold' : 'drag'}<span class="glyphs">${padIcons(['RT'])}</span>`;
  }

  /** Drop any half-finished pointer gesture (e.g. when a menu hides the HUD). */
  private resetDriverControls(): void {
    this.throttlePointer = null;
    this.pedalPointer = null;
    this.throttleValue = 0;
    this.laneChangeHeld = false;
    this.hornHeld = false;
    this.push?.reset();
    this.hud.querySelectorAll<HTMLElement>('.lane-hold, .horn-hold').forEach((btn) => btn.classList.remove('active'));
    this.paintThrottle();
  }

  private paintThrottle(): void {
    const level = Math.max(this.throttleValue, this.appliedThrottle);
    const pct = Math.round(level * 100);
    if (this.throttleFill) this.throttleFill.style.height = `${pct}%`;
    if (this.throttleKnob) this.throttleKnob.style.bottom = `${pct}%`;
    if (this.mobileFill) this.mobileFill.style.height = `${pct}%`;
    if (this.mobileValue) this.mobileValue.textContent = `${pct}%`;
  }

  /** Reflect keyboard/gamepad input on the on-screen controls. */
  /** True while an on-screen BOOST button is held. */
  get boostHeld(): boolean {
    return this.push.held;
  }

  setDriverFeedback(throttle: number, laneHeld: boolean, horn = false, boost = false): void {
    this.hud.querySelectorAll<HTMLElement>('.horn-hold').forEach((btn) => btn.classList.toggle('active', horn));
    this.push.setFeedback(boost);
    const next = Math.max(0, Math.min(1, throttle));
    if (Math.abs(next - this.appliedThrottle) > 0.005) {
      this.appliedThrottle = next;
      this.paintThrottle();
    }
    this.hud.querySelectorAll<HTMLElement>('.lane-hold').forEach((btn) => {
      btn.classList.toggle('active', laneHeld);
    });
  }

  /** Modal plumbing for the screens in Panels.ts. */
  get modalApi(): ModalApi {
    return {
      open: (html) => this.openModal(html),
      close: () => this.closeModal(),
      emit: (a, p) => this.emit(a, p),
      toast: (t, k) => this.toast(t, k),
    };
  }

  /** Hide or show the whole driving HUD (the instant replay hides it). */
  setHudVisible(visible: boolean): void {
    this.hud.style.display = visible ? '' : 'none';
    this.hideToastHost(visible);
  }

  /** A dialog is open (over the menu or the race). */
  get hasModal(): boolean {
    return this.modalHost.childElementCount > 0;
  }

  get hasOverlay(): boolean {
    return !!this.menu || this.modalHost.childElementCount > 0;
  }

  /** True while the track editor is open — the sim must pause behind it. */
  get editorOpen(): boolean {
    return !!this.editor;
  }

  // ---------- Menu ----------

  /** Inner HTML of the session players panel: big count, status pill, driver list. */
  private playersPanelHtml(data: MenuData): string {
    const statusClass = data.role === 'host' ? 'host' : data.role === 'guest' ? 'online' : 'offline';
    const rows = data.players.map((p) => `
      <div class="player-row ${p.isLocal ? 'me' : ''}">
        <span class="dot" style="background:${hex(CAR_COLORS[p.colorIndex % CAR_COLORS.length])}"></span>
        <span class="nm">${esc(p.name)}${p.isLocal ? ' (you)' : ''}</span>
        ${p.isHost && data.role !== 'solo' ? '<span class="tag">host</span>' : ''}
        ${!p.isHost && p.ready !== undefined ? `<span class="tag ${p.ready ? 'ready' : 'waiting'}">${p.ready ? '✓ ready' : 'not ready'}</span>` : ''}
      </div>`).join('');
    // Guests race the host's grid; their own AI setting is irrelevant.
    const aiRow = data.aiCount > 0 && data.role !== 'guest'
      ? `<div class="player-row ai"><span class="dot ai"></span><span class="nm">${data.aiCount} AI driver${data.aiCount === 1 ? '' : 's'}</span><span class="tag">${esc(data.difficulty)}</span></div>`
      : '';
    const hint = data.role === 'host' && data.players.length < 2
      ? '<div class="players-hint">No rivals connected yet — press “Invite players” to create a link. Friends can join at any time, even mid-race.</div>'
      : data.role === 'guest'
        ? '<div class="players-hint">You are a guest: the host picks the circuit, the AI field and when each session starts.</div>'
        : '';
    return `
      <div class="players-count">
        <div class="players-num">${data.players.length}</div>
        <div class="players-num-sub">players joined</div>
        <div class="players-status ${statusClass}">${esc(data.netStatus)}</div>
      </div>
      <div class="players-list">${rows}${aiRow}${hint}</div>`;
  }

  /** Paint swatches + body-style picker for the racer profile. */
  private profileHtml(data: MenuData, medals = '', detailsOpen = false): string {
    const swatches = CAR_COLORS.map((c, i) => `
      <button class="swatch ${i === data.colorIndex ? 'active' : ''}" data-color="${i}" style="background:${hex(c)}" title="Paint ${i + 1}" aria-label="Paint ${i + 1}"></button>`).join('');
    const locked = data.setupLocked ? 'disabled title="Set by the host"' : '';
    const designs = CAR_DESIGNS.map((name, i) => `
      <button class="design-chip ${i === data.design ? 'active' : ''}" data-design="${i}">${esc(name)}</button>`).join('');
    return `
      <div class="profile-panel">
        <div class="car-preview" id="car-preview" title="Drag to turn the car">
          <div class="car-preview-tag">
            <b>${esc(data.playerName)}</b>
            <span>${esc(CAR_DESIGNS[data.design] ?? '')}</span>
          </div>
        </div>
        <label class="profile-row"><span class="row-label">Name</span><input id="menu-name" maxlength="18" value="${esc(data.playerName)}" /></label>
        <div class="profile-row"><span class="row-label">Paint</span><div class="swatches">${swatches}</div></div>
        <div class="profile-row"><span class="row-label">Body</span><div class="designs">${designs}</div></div>
        <div class="profile-setup">
          <div class="profile-row setup-row"><span class="row-label">Gearing${infoTip(GEAR_TIP)}</span>
            <span class="setup-end">short</span>${setupSlider('gear', 'menu-gear', data.setup.gear, locked)}<span class="setup-end">long</span></div>
          <div class="profile-row setup-row"><span class="row-label">Magnet${infoTip(MAGNET_TIP)}</span>
            <span class="setup-end">loose</span>${setupSlider('magnet', 'menu-magnet', data.setup.magnet, locked)}<span class="setup-end">strong</span></div>
          <div class="profile-note">${data.setupLocked
            ? 'Magnet and gearing are set by the host — every car in the room runs the same setup.'
            : data.role === 'host' && data.sharedSetup
              ? 'Your magnet and gearing apply to every driver in the room, so the race stays fair.'
              : data.role === 'host'
                ? 'Every driver tunes their own magnet and gearing.'
                : data.role === 'guest'
                  ? 'The host lets every driver tune their own car — this setup is yours.'
                  : 'Saved in this browser — your setup is ready next time.'}</div>
        </div>
        <details class="profile-details" id="profile-details" ${detailsOpen ? 'open' : ''}>
          <summary>
            <span class="summary-title">More customisation</span>
            <span class="summary-hint">Finish · livery · number · horn</span>
          </summary>
          <div class="profile-details-body">
            ${data.cosmeticsHtml ?? ''}
          </div>
        </details>
        ${medals}
      </div>`;
  }

  /** Live-refresh of the players panel while the menu stays open (peer join/leave). */
  updateMenuPlayers(data: MenuData): void {
    const panel = this.menu?.querySelector<HTMLElement>('#menu-players');
    if (panel) panel.innerHTML = data.party ? this.partyPlayersHtml(data) : this.playersPanelHtml(data);
  }

  /** Party host: show the broadcast graphics instead of the driving HUD. */
  setBroadcastMode(on: boolean): void {
    this.broadcastMode = on;
    if (!on) this.broadcast.show(false);
    else if (!this.menu) {
      this.hud.style.display = 'none';
      this.broadcast.show(true);
    }
  }

  /** The party lobby's driver tiles. */
  private partyPlayersHtml(data: MenuData): string {
    const drivers = data.players.filter((p) => !p.isLocal);
    const tiles = drivers.map((p) => `
      <div class="party-tile ${p.ready ? 'ready' : ''}" style="--paint:${hex(CAR_COLORS[p.colorIndex % CAR_COLORS.length])}">
        <span class="party-tile-car"></span>
        <b>${esc(p.name)}</b>
        <span class="tag ${p.ready ? 'ready' : 'waiting'}">${p.ready ? '✓ Ready' : 'Getting ready'}</span>
      </div>`).join('');
    const ai = data.aiCount > 0
      ? `<div class="party-tile ai"><span class="party-tile-car"></span><b>${data.aiCount} AI driver${data.aiCount === 1 ? '' : 's'}</b><span class="tag">${esc(data.difficulty)}</span></div>`
      : '';
    const watching = data.party?.spectators.length
      ? `<div class="party-watching">Watching: ${data.party.spectators.map(esc).join(', ')}</div>` : '';
    const empty = drivers.length === 0
      ? '<div class="party-empty"><b>Waiting for drivers</b><span>Scan the code with a phone and it becomes your controller.</span></div>' : '';
    const lobby = data.lobby;
    const readyLine = lobby && lobby.guests > 0
      ? `<div class="lobby-status ${lobby.readyCount >= lobby.guests ? 'all' : ''}">${lobby.readyCount >= lobby.guests
        ? '✓ Every driver is READY'
        : `${lobby.readyCount}/${lobby.guests} drivers READY: they press READY on their phone`}</div>`
      : '';
    return `<div class="party-count">${drivers.length} joined</div><div class="party-tiles">${tiles}${ai}</div>${empty}${watching}${readyLine}`;
  }

  /** The big-screen lobby of party mode: QR code, drivers, circuit and start. */
  private partyLobbyHtml(data: MenuData, cards: string): string {
    const party = data.party!;
    const join = party.link && party.code
      ? `<div class="party-qr">${qrSvg(party.link, 'Scan to join the race')}</div>
         <div class="party-code-label">Room code</div>
         <div class="party-code">${esc(party.code)}</div>
         <div class="party-link">${esc(party.link)}</div>
         <button class="btn small" data-menu="party-copy">Copy link</button>
         ${party.localOnly ? '<div class="party-warn">This page runs on <b>localhost</b>, so phones cannot open the link. Open the game from your network address (for example <b>npx vite --host</b>) or from the published site.</div>' : ''}`
      : party.error
        ? `<div class="party-qr pending"><span>!</span></div><div class="party-warn">${esc(party.error)}</div><button class="btn primary" data-menu="party-retry">Try again</button>`
        : '<div class="party-qr pending"><span class="spinner"></span></div><div class="party-code-label">Opening the room…</div>';
    return `
      <div class="menu party">
        <header class="menu-head">
          <div class="brand">
            <div class="brand-mark">SC</div>
            <div><h1>SlotCar Arena <span class="party-badge">Party</span></h1><p>Join with your phone and race on the big screen.</p></div>
          </div>
          <nav class="menu-tools" aria-label="Game options">
            <button class="btn small ghost" data-menu="settings">Settings</button>
            <button class="btn small ghost" data-menu="sound">${data.soundEnabled ? 'Sound: On' : 'Sound: Off'}</button>
            <button class="btn small danger" data-menu="leave-net">End party</button>
          </nav>
        </header>
        <div class="party-body">
          <section class="menu-card party-join">
            <h2 class="card-title">Scan to join</h2>
            ${join}
          </section>
          <section class="menu-card party-drivers">
            <h2 class="card-title">Drivers</h2>
            <div id="menu-players">${this.partyPlayersHtml(data)}</div>
            <div class="sx-menu-slot" id="menu-social"></div>
            <div class="option-grid">
              <div class="option">
                <span class="option-label">AI opponents</span>
                <div class="stepper">
                  <button class="btn small" data-menu="ai-minus" aria-label="Fewer AI opponents">−</button>
                  <b>${data.aiCount}</b>
                  <button class="btn small" data-menu="ai-plus" aria-label="More AI opponents">+</button>
                </div>
              </div>
              <label class="option">
                <span class="option-label">Difficulty</span>
                <select id="menu-difficulty">
                  ${['easy', 'medium', 'hard'].map((d) => `<option value="${d}" ${data.difficulty === d ? 'selected' : ''}>${d[0].toUpperCase() + d.slice(1)}</option>`).join('')}
                </select>
              </label>
              <label class="option" title="${esc(RACE_MODE_OPTIONS.find((o) => o.id === data.raceMode)?.hint ?? '')}">
                <span class="option-label">Race mode</span>
                <select id="menu-race-mode">${RACE_MODE_OPTIONS.map((o) => `<option value="${o.id}" ${o.id === data.raceMode ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
              </label>
              <label class="option">
                <span class="option-label">Race length</span>
                <select id="menu-race-length">${RACE_LENGTH_OPTIONS.map((o) => `<option value="${o.id}" ${o.id === data.raceLength ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
              </label>
              <label class="option" title="${esc(PUSH_TO_PASS_OPTIONS.find((o) => o.id === (data.pushToPass ?? 'off'))?.hint ?? '')}">
                <span class="option-label">Push-to-pass</span>
                <select id="menu-push">${PUSH_TO_PASS_OPTIONS.map((o) => `<option value="${o.id}" ${o.id === (data.pushToPass ?? 'off') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
              </label>
              <div class="option">
                <span class="option-label">Safety car</span>
                <button class="btn small toggle ${data.safetyCarEnabled ? 'on' : ''}" data-menu="toggle-safety">${data.safetyCarEnabled ? 'On' : 'Off'}</button>
              </div>
              ${this.raceRulesHtml(data)}
              <div class="option">
                <span class="option-label">Car setup</span>
                <button class="btn small toggle ${data.sharedSetup ? 'on' : ''}" data-menu="toggle-shared-setup" title="Same for all: every car runs a balanced setup. Own setups: each driver tunes magnet and gearing on their phone.">${data.sharedSetup ? 'Same for all' : 'Own setups'}</button>
              </div>
            </div>
            <div class="menu-actions party-start">
              ${data.canResume ? '<button class="btn primary hero" data-menu="resume">Back to the race<small>Esc</small></button>' : ''}
              <button class="btn ${data.canResume ? '' : 'primary'} hero" data-menu="quick">Start race<small>Straight to the grid</small></button>
              <button class="btn red hero" data-menu="weekend">Race weekend<small>Practice · Qualifying · Race</small></button>
            </div>
          </section>
        </div>
        <section class="circuit-section">
          <div class="card-head">
            <h2 class="card-title">Circuit</h2>
            <div class="card-actions"><button class="btn small ghost" data-menu="library">Track Library</button></div>
          </div>
          <div class="map-grid party-maps">${cards}</div>
        </section>
      </div>`;
  }

  showMenu(data: MenuData): void {
    this.closeModal();
    this.destroyEditor();
    this.resetDriverControls();
    this.hud.style.display = 'none';
    this.hideToastHost(false);
    // The menu is rebuilt on every change (paint, body, circuit, AI count…):
    // keep the scroll position and the focused control, or every pick would
    // throw the player back to the top of the page.
    const prevScroll = this.menu?.querySelector<HTMLElement>('.menu')?.scrollTop ?? 0;
    const focused = this.menu?.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const focusKey = focused ? focusSelector(focused) : null;
    // Paint/body picks rebuild the menu: keep the customisation drawer open.
    const detailsOpen = this.menu?.querySelector<HTMLDetailsElement>('#profile-details')?.open ?? false;
    this.menu?.remove();
    const maps = [...data.maps, ...data.customMaps];
    const medalBook = loadMedalBook();
    // A guest may race on the host's own circuit: show it even if it is not in this library.
    if (data.role === 'guest' && !maps.some((m) => m.id === data.activeMap.id)) maps.unshift(data.activeMap);
    const cards = maps.map((map) => {
      const isCustom = !map.id.startsWith('builtin_');
      const lapLength = mapLengthLabel(map);
      const badges = `<span class="badge ${map.theme}">${map.theme}</span><span class="badge">${map.laneCount} lanes</span>${lapLength ? `<span class="badge length" title="Lap length">${lapLength}</span>` : ''}${isCustom ? '<span class="badge custom">custom</span>' : ''}`;
      return `<div class="map-card ${map.id === data.activeMapId ? 'active' : ''}" data-map="${esc(map.id)}">
        <div class="map-card-top">
          <div>
            <h3>${esc(map.name)}</h3>
            <div class="meta">${badges}</div>
          </div>
          ${thumbWithMedal(mapPreviewSvg(map), bestMedal(map, medalBook))}
        </div>
        <div class="desc">${esc(map.description || `By ${map.author}`)}</div>
      </div>`;
    }).join('');

    const guest = data.role === 'guest';
    const solo = data.role === 'solo';
    const championshipLabel = data.championship
      ? `Championship <small>Round ${Math.min(data.championship.round + 1, data.championship.rounds)} of ${data.championship.rounds}</small>`
      : 'Championship <small>A season, F1 points</small>';
    // Race card: the big "go" buttons first, then the other modes, then the
    // options every one of them uses.
    const hostPick = data.activeMap;
    // Online lobby: a guest's READY toggle, and the host's count of who is set.
    const lobby = data.lobby;
    const lobbyButton = guest && lobby
      ? `<button class="btn ${lobby.youReady ? 'ready-on' : 'primary'} hero" data-menu="lobby-ready">${lobby.youReady
        ? `Ready ✓<small>${lobby.readyCount}/${lobby.guests} ready · waiting for the host — tap to undo</small>`
        : 'READY<small>Tell the host you are set for the next session</small>'}</button>`
      : '';
    const allReady = !!lobby && lobby.readyCount >= lobby.guests;
    const lobbyStatus = !guest && lobby && lobby.guests > 0
      ? `<div class="lobby-status ${allReady ? 'all' : ''}">${allReady
        ? '✓ Every guest is READY — start when you like'
        : `${lobby.readyCount}/${lobby.guests} guests READY — the start waits for them`}</div>`
      : '';
    const playButtons = guest ? `
          <div class="host-pick">
            <div class="host-pick-text">
              <span class="option-label">Host's circuit</span>
              <h3>${esc(hostPick.name)}</h3>
              <div class="meta"><span class="badge ${hostPick.theme}">${hostPick.theme}</span><span class="badge">${hostPick.laneCount} lanes</span>${mapLengthLabel(hostPick) ? `<span class="badge length">${mapLengthLabel(hostPick)}</span>` : ''}</div>
            </div>
            ${mapPreviewSvg(hostPick)}
          </div>
          ${lobbyButton}
          <button class="btn hero" data-menu="resume">Back to the race</button>` : `
          ${lobbyStatus}
          ${data.canResume ? '<button class="btn primary hero" data-menu="resume">Resume<small>Back to your session · Esc</small></button>' : ''}
          <button class="btn ${data.canResume ? '' : 'primary'} hero" data-menu="quick">Quick Race<small>Straight to the grid</small></button>
          <button class="btn red hero" data-menu="weekend" title="Practice → Qualifying → Race, chained automatically">Race Weekend<small>Practice · Qualifying · Race</small></button>`;
    const modeButtons = guest ? '' : `
        <div class="mode-row">
          ${solo ? '<button class="btn mode party-mode" data-menu="party" title="Host on this screen without a car: friends join by scanning a QR code with their phones, and the race plays like a TV broadcast">Party Mode <small>Big screen · phones as controllers</small></button>' : ''}
          ${solo ? '<button class="btn mode" data-menu="timetrial" title="No rivals, no wear: race your best-lap ghost">Time Trial <small>Beat your ghost</small></button>' : ''}
          <button class="btn mode" data-menu="championship" title="A season of races with F1 points">${championshipLabel}</button>
        </div>`;
    const options = guest ? '' : `
        <div class="option-grid">
          <div class="option">
            <span class="option-label">AI opponents</span>
            <div class="stepper">
              <button class="btn small" data-menu="ai-minus" aria-label="Fewer AI opponents">−</button>
              <b>${data.aiCount}</b>
              <button class="btn small" data-menu="ai-plus" aria-label="More AI opponents">+</button>
            </div>
          </div>
          <label class="option">
            <span class="option-label">Difficulty</span>
            <select id="menu-difficulty">
              <option value="easy" ${data.difficulty === 'easy' ? 'selected' : ''}>Easy</option>
              <option value="medium" ${data.difficulty === 'medium' ? 'selected' : ''}>Medium</option>
              <option value="hard" ${data.difficulty === 'hard' ? 'selected' : ''}>Hard</option>
            </select>
          </label>
          <label class="option" title="${esc(RACE_MODE_OPTIONS.find((o) => o.id === data.raceMode)?.hint ?? '')}">
            <span class="option-label">Race mode</span>
            <select id="menu-race-mode">${RACE_MODE_OPTIONS.map((o) => `<option value="${o.id}" ${o.id === data.raceMode ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
          </label>
          <label class="option">
            <span class="option-label">Race length</span>
            <select id="menu-race-length">${RACE_LENGTH_OPTIONS.map((o) => `<option value="${o.id}" ${o.id === data.raceLength ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
          </label>
          <label class="option" title="${esc(PUSH_TO_PASS_OPTIONS.find((o) => o.id === (data.pushToPass ?? 'off'))?.hint ?? '')}">
            <span class="option-label">Push-to-pass</span>
            <select id="menu-push">${PUSH_TO_PASS_OPTIONS.map((o) => `<option value="${o.id}" ${o.id === (data.pushToPass ?? 'off') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>
          </label>
          <div class="option">
            <span class="option-label">Safety car</span>
            <button class="btn small toggle ${data.safetyCarEnabled ? 'on' : ''}" data-menu="toggle-safety" title="With the safety car off, a deslotted car is simply reslotted by the marshal">${data.safetyCarEnabled ? 'On' : 'Off'}</button>
          </div>
          ${this.raceRulesHtml(data)}
          ${data.role === 'host' ? `
          <div class="option">
            <span class="option-label">Car setup</span>
            <button class="btn small toggle ${data.sharedSetup ? 'on' : ''}" data-menu="toggle-shared-setup" title="Host's setup: every car runs your magnet and gearing. Own setups: each driver tunes their own car.">${data.sharedSetup ? "Host's for all" : 'Own setups'}</button>
          </div>` : ''}
        </div>`;
    const netButtons = solo ? `
          <button class="btn small" data-menu="host">Host a room</button>
          <button class="btn small" data-menu="join">Join a room</button>
          <button class="btn small ghost" data-menu="spectate" title="Join a room without a car and watch the race">Watch a race</button>` : `
          ${data.role === 'host' ? '<button class="btn small" data-menu="host-panel">Invite players</button>' : ''}
          ${data.isMultiplayer ? '<button class="btn small danger" data-menu="leave-net">Leave session</button>' : ''}`;
    const trackButtons = `
          ${data.canSaveTrack ? '<button class="btn small" data-menu="save-host-track">Save this circuit</button>' : ''}
          ${data.testingCustom ? '<button class="btn small" data-menu="edit-track">Back to Track Editor</button>' : ''}
          ${data.canEditTrack ? '<button class="btn small" data-menu="edit-active-track" title="Open the selected circuit in the Track Editor">Edit this circuit</button>' : ''}
          ${data.canCopyTrack ? '<button class="btn small" data-menu="copy-active-track" title="Open a copy of the selected circuit in the Track Editor — the original stays as it is">Edit a copy</button>' : ''}
          ${guest ? '' : '<button class="btn small" data-menu="editor">Track Editor</button>'}
          <button class="btn small ghost" data-menu="library">Track Library</button>`;

    const menu = document.createElement('div');
    menu.className = data.party ? 'menu-wrap party-wrap' : 'menu-wrap';
    this.broadcast.show(false);
    if (data.party) menu.innerHTML = this.partyLobbyHtml(data, cards);
    else menu.innerHTML = `
      <div class="menu">
        <header class="menu-head">
          <div class="brand">
            <div class="brand-mark">SC</div>
            <div><h1>SlotCar Arena</h1><p>Real slot-car racing. No server. No downloads. Just you and the track.</p></div>
          </div>
          <nav class="menu-tools" aria-label="Game options">
            <button class="btn small ghost" data-menu="tutorial">How to Play</button>
            <button class="btn small ghost" data-menu="controls">Controls</button>
            <button class="btn small ghost" data-menu="achievements" title="Challenges, progress and the cosmetics they unlock">Achievements</button>
            <button class="btn small ghost" data-menu="settings">Settings</button>
            <button class="btn small ghost" data-menu="sound">${data.soundEnabled ? 'Sound: On' : 'Sound: Off'}</button>
            ${data.canInstall ? '<button class="btn small ghost" data-menu="install" title="Install as an app — plays offline">Install App</button>' : ''}
            ${data.updateReady ? '<button class="btn small primary" data-menu="update" title="A new version is ready: reload onto it">Update now</button>' : ''}
          </nav>
        </header>
        ${data.role === 'host' ? `
        <div class="role-banner host">
          <div><b>You are hosting this room</b><span>${data.players.length - 1} guest${data.players.length === 2 ? '' : 's'} connected · you control the circuit, the AI field and every session start</span></div>
        </div>` : guest ? `
        <div class="role-banner guest">
          <div><b>Guest in ${esc(data.players.find((p) => p.isHost)?.name ?? 'the host')}'s room</b><span>Press READY when your car is set — the host starts the session once everyone is ready</span></div>
        </div>` : ''}
        <div class="menu-body">
          <section class="menu-card race-card">
            <h2 class="card-title">Race</h2>
            <div class="menu-actions">${playButtons}</div>
            ${modeButtons}
            ${options}
          </section>
          <section class="menu-card car-card">
            <h2 class="card-title">Your car</h2>
            ${this.profileHtml(data, medalCountHtml(medalCounts(maps, medalBook), maps.length), detailsOpen)}
          </section>
          <section class="menu-card players-card">
            <div class="card-head">
              <h2 class="card-title">${solo ? 'Players' : 'Session players'}</h2>
              <div class="card-actions">${netButtons}</div>
            </div>
            <div class="players-panel" id="menu-players">${this.playersPanelHtml(data)}</div>
            <div class="sx-menu-slot" id="menu-social"></div>
          </section>
        </div>
        <section class="circuit-section">
          <div class="card-head">
            <h2 class="card-title">${guest ? 'Circuit <small>chosen by the host</small>' : 'Circuit'}</h2>
            <div class="card-actions">${trackButtons}</div>
          </div>
          <div class="map-grid ${guest ? 'guest-locked' : ''}">${cards}</div>
        </section>
        <footer class="menu-footer">
          <div class="hint">${CONTROLS.filter((c) => c.card).map((c) => `<b>${esc(c.action.replace(/ \(.*\)$/, ''))}:</b> ${esc(c.card!)}`).join(' · ')} · On touch screens use the big pedal and the LANE CHANGE button — the full list is under <b>Controls</b>.</div>
        </footer>
      </div>`;
    this.root.appendChild(menu);
    this.menu = menu;
    menu.querySelector<HTMLElement>('.menu')!.scrollTop = prevScroll;
    if (focusKey) menu.querySelector<HTMLElement>(focusKey)?.focus({ preventScroll: true });
    const previewSlot = menu.querySelector<HTMLElement>('#car-preview');
    if (previewSlot) this.carPreview.attach(previewSlot, data.colorIndex, data.design, data.cosmetics);
    bindCosmeticsPicker(menu, (slot: CosmeticSlot, value) => this.emit('set-cosmetic', { slot, value }));

    menu.querySelectorAll<HTMLElement>('[data-map]').forEach((card) => {
      card.onclick = () => this.emit('select-map', card.dataset.map);
    });
    menu.querySelectorAll<HTMLButtonElement>('[data-menu]').forEach((btn) => {
      btn.onclick = () => this.emit(btn.dataset.menu!);
    });
    const nameInput = menu.querySelector<HTMLInputElement>('#menu-name');
    if (nameInput) nameInput.onchange = () => this.emit('set-name', nameInput.value);
    menu.querySelectorAll<HTMLButtonElement>('[data-color]').forEach((btn) => {
      btn.onclick = () => this.emit('set-color', Number(btn.dataset.color));
    });
    menu.querySelectorAll<HTMLButtonElement>('[data-design]').forEach((btn) => {
      btn.onclick = () => this.emit('set-design', Number(btn.dataset.design));
    });
    const raceLength = menu.querySelector<HTMLSelectElement>('#menu-race-length');
    if (raceLength) raceLength.onchange = () => this.emit('set-race-length', raceLength.value);
    const raceMode = menu.querySelector<HTMLSelectElement>('#menu-race-mode');
    if (raceMode) raceMode.onchange = () => this.emit('set-race-mode', raceMode.value);
    const push = menu.querySelector<HTMLSelectElement>('#menu-push');
    if (push) push.onchange = () => this.emit('set-push-to-pass', push.value);
    const deslotPenalty = menu.querySelector<HTMLSelectElement>('#menu-deslot-penalty');
    if (deslotPenalty) deslotPenalty.onchange = () => this.emit('set-deslot-penalty', Number(deslotPenalty.value));
    const magnet = menu.querySelector<HTMLInputElement>('#menu-magnet');
    if (magnet) magnet.onchange = () => this.emit('set-setup', { magnet: Number(magnet.value) / 100 });
    const gear = menu.querySelector<HTMLInputElement>('#menu-gear');
    if (gear) gear.onchange = () => this.emit('set-setup', { gear: Number(gear.value) / 100 });
    menu.querySelectorAll<HTMLInputElement>('input[data-setup]').forEach((input) => {
      input.oninput = () => updateSetupTip(input);
    });
    const difficulty = menu.querySelector<HTMLSelectElement>('#menu-difficulty');
    if (difficulty) {
      difficulty.onchange = () => this.emit('set-difficulty', difficulty.value);
    }
  }

  /** Contact and deslot rules (the host's call in a room). */
  private raceRulesHtml(data: MenuData): string {
    const knock = !!data.rearKnockOff;
    const penalty = data.deslotPenalty ?? PHYSICS.deslotPenalty;
    const seconds: number[] = [];
    for (let n = DESLOT_PENALTY_MIN; n <= DESLOT_PENALTY_MAX; n++) seconds.push(n);
    return `
          <div class="option">
            <span class="option-label">Knock-offs from behind</span>
            <button class="btn small toggle ${knock ? 'on' : ''}" data-menu="toggle-rear-knock" title="On: ramming the car ahead (or switching into its tail) can throw it out of the slot. Off: the car ahead always rides the hit out — only the rammer pays.">${knock ? 'On' : 'Off'}</button>
          </div>
          <label class="option" title="Seconds added to a driver's race time for every deslot">
            <span class="option-label">Deslot penalty</span>
            <select id="menu-deslot-penalty">${seconds.map((n) => `<option value="${n}" ${n === penalty ? 'selected' : ''}>${n} s</option>`).join('')}</select>
          </label>`;
  }

  hideMenu(): void {
    this.menu?.remove();
    this.menu = null;
    this.resetDriverControls();
    this.hud.style.display = this.broadcastMode ? 'none' : '';
    this.broadcast.show(this.broadcastMode);
    this.hideToastHost(true);
  }

  private hideToastHost(show: boolean): void {
    this.toastHost.style.display = show ? '' : 'none';
  }

  // ---------- HUD ----------

  updateHUD(data: HUDData): void {
    if (this.hud.style.display === 'none') return;
    this.push.update(data.push ?? null);
    const $ = this.hudById;
    const gridStage = data.weekend.active && data.weekend.stage === 'grid';
    setText($('hud-session'), gridStage ? 'GRID' : data.session.type.toUpperCase());

    if (data.session.phase === 'countdown') {
      setText($('hud-clock'), data.session.type === 'race'
        ? 'LIGHTS'
        : Math.ceil(data.session.countdown).toString());
    } else if (data.session.type === 'race') {
      setText($('hud-clock'), formatTime(data.session.clock));
    } else if (data.session.timeLimit <= 0) {
      setText($('hud-clock'), formatTime(data.session.clock));
    } else {
      const remaining = Math.max(0, data.session.timeLimit - data.session.clock);
      setText($('hud-clock'), formatTime(remaining));
    }
    // The big lap counter carries the lap number while a session runs, so
    // the line under the clock only adds what it does not say.
    const lapBanner = this.lapBannerLive(data);
    const sub = $('hud-sub');
    setText(sub, data.session.phase === 'countdown'
      ? data.session.type === 'race' ? 'Watch the lights — do not jump it' : 'Grid forming'
      : gridStage
        ? 'On the grid — ready up for the race'
        : data.timeTrial
          ? 'Time trial — beat the ghost'
        : data.session.type === 'race' && data.session.pursuit
          ? `Pursuit · ${data.session.pursuit.order.length - data.session.pursuit.out.length}/${data.session.pursuit.order.length} running`
        : data.session.type === 'race' && data.totalLaps === 0
          ? `${lapBanner ? '' : `Lap ${Math.max(1, data.lap)} · `}${data.session.clock >= data.session.timeLimit ? 'last lap' : `${formatTime(Math.max(0, data.session.timeLimit - data.session.clock))} left`}`
        : data.session.type === 'race'
          ? lapBanner ? '' : `Lap ${Math.min(Math.max(1, data.lap), Math.max(1, data.totalLaps))} of ${data.totalLaps}`
          : lapBanner ? '' : data.session.phase === 'running' ? 'Session running' : 'Session complete');
    setStyle(sub, 'display', sub.textContent ? '' : 'none');

    // F1 start lights for races; the plain 3-2-1 number for other sessions.
    const raceCountdown = data.session.phase === 'countdown' && data.session.type === 'race';
    const countdown = $('hud-countdown');
    setStyle(countdown, 'display', data.session.phase === 'countdown' && !raceCountdown ? '' : 'none');
    if (data.session.phase === 'countdown' && !raceCountdown) {
      setText(countdown, String(Math.max(1, Math.ceil(data.session.countdown))));
    }
    const lights = $('hud-start-lights');
    setStyle(lights, 'display', raceCountdown ? '' : 'none');
    if (raceCountdown) {
      this.hudAll<HTMLElement>('#hud-start-lights .light-pod').forEach((pod, i) => {
        pod.classList.toggle('lit', i < data.session.startLights);
      });
    }

    // Race-weekend progress: practice → qualifying → grid → race.
    this.updateWeekendChips(data.weekend);
    this.updateReadyBar(data.weekend.ready);
    // The weekend drives its own sessions; manual start buttons step aside.
    // Guests never see session controls at all — only the host runs them.
    const manual = !data.weekend.active;
    const controlsSessions = data.role !== 'guest';
    this.hudAll<HTMLButtonElement>('[data-hud="practice"], [data-hud="qualifying"], [data-hud="race"]').forEach((btn) => {
      setStyle(btn, 'display', manual && controlsSessions ? '' : 'none');
    });
    this.hudAll<HTMLButtonElement>('[data-hud="skip"]').forEach((btn) => {
      setStyle(btn, 'display', controlsSessions ? '' : 'none');
    });
    this.hudAll<HTMLButtonElement>('.host-only').forEach((btn) => {
      setStyle(btn, 'display', data.role === 'host' ? '' : 'none');
    });
    this.hud.classList.toggle('role-host', data.role === 'host');
    this.hud.classList.toggle('role-guest', data.role === 'guest');
    const roleLabel = $('hud-role-label');
    setText(roleLabel, data.role === 'host' ? 'Hosting' : data.role === 'guest' ? 'Guest' : 'Network');
    // While the grid-stage results modal is open, keep its READY state live.
    if (data.weekend.ready) this.syncWeekendModal(data.weekend.ready);

    const delta = $('hud-delta');
    setStyle(delta, 'display', data.timeTrial ? '' : 'none');
    if (data.timeTrial) {
      const d = data.timeTrial.delta;
      const sec = data.timeTrial.sector;
      const text = d === null ? `vs ${data.timeTrial.vs}` : `${d <= 0 ? '−' : '+'}${Math.abs(d).toFixed(2)} vs ${data.timeTrial.vs}`;
      const secText = sec ? `S${sec.sector} ${sec.delta <= 0 ? '−' : '+'}${Math.abs(sec.delta).toFixed(2)}` : '';
      const key = `${text}|${secText}`;
      if (delta.dataset.key !== key) {
        delta.dataset.key = key;
        delta.textContent = text;
        if (sec) {
          const span = document.createElement('span');
          span.className = `sec-delta ${sec.delta <= 0 ? 'ahead' : 'behind'}`;
          span.textContent = secText;
          delta.appendChild(span);
        }
      }
      delta.classList.toggle('ahead', d !== null && d <= 0);
      delta.classList.toggle('behind', d !== null && d > 0);
    }
    const sectorsHtml = data.sectors && !data.spectating ? sectorChipsHtml(data.sectors) : '';
    if (sectorsHtml !== this.sectorsHtml) {
      this.sectorsHtml = sectorsHtml;
      $('hud-sectors').innerHTML = sectorsHtml;
    }

    const banner = $('hud-safety-banner');
    setStyle(banner, 'display', data.safety.active ? '' : 'none');
    if (data.safety.active) setText(banner, safetyBannerText(data));

    this.updateDriving(data);
    this.updateGripGauge(data);
    setText($('hud-speed'), String(Math.round(data.speed * 3.6)));
    setStyle($('hud-speed-bar'), 'width', `${Math.min(100, (data.speed / data.maxSpeed) * 100)}%`);
    // Slipstream tag: a tandem (bumpers locked together) outranks a plain tow.
    const draftEl = $('hud-draft');
    const draftMode = data.tandem > 0.5 ? 'tandem' : data.draft > 0.25 ? 'tow' : '';
    setText(draftEl, draftMode === 'tandem' ? 'BUMP DRAFT' : draftMode === 'tow' ? 'SLIPSTREAM' : '');
    setClass(draftEl, `draft-badge${draftMode ? ` on ${draftMode}` : ''}`);
    // The lap being driven, matching the session bar's "Lap N of M". The grid
    // sits behind the line, so `lap` already counts the lap under way (0 on
    // the grid, 1 after the first crossing).
    const currentLap = data.totalLaps > 0 ? Math.min(Math.max(1, data.lap), data.totalLaps) : Math.max(1, data.lap);
    this.updateLapTimes(data);
    setText($('hud-lane'), data.inPit ? (data.pitLine === 2 ? 'PIT 2' : 'PIT') : String(data.lane + 1));
    const tyreHealth = Math.round(Math.max(0, 1 - data.wear) * 100);
    const tyreColor = tyreHealth < 35 ? 'var(--red)' : tyreHealth < 65 ? 'var(--amber)' : 'var(--green)';
    const tyresEl = $('hud-tyres');
    setText(tyresEl, `${tyreHealth}%`);
    setStyle(tyresEl, 'color', tyreColor);
    const tyreBar = $('hud-tyre-bar');
    setStyle(tyreBar, 'width', `${tyreHealth}%`);
    setStyle(tyreBar, 'background', tyreColor);

    const fuel = Math.round(Math.max(0, data.fuel) * 100);
    const fuelColor = fuel < 22 ? 'var(--red)' : fuel < 45 ? 'var(--amber)' : 'var(--green)';
    const fuelEl = $('hud-fuel');
    setText(fuelEl, fuel <= 0 ? 'EMPTY' : `${fuel}%`);
    setStyle(fuelEl, 'color', fuelColor);
    const fuelBar = $('hud-fuel-bar');
    setStyle(fuelBar, 'width', `${fuel}%`);
    setStyle(fuelBar, 'background', fuelColor);

    // Big, colour-coded cards stay on screen all the time so players actually
    // watch the consumables instead of discovering them in the standings.
    const fuelCard = $('hud-fuel-card');
    fuelCard.classList.toggle('warn', fuel < 45 && fuel >= 22);
    fuelCard.classList.toggle('urgent', fuel < 22);
    const tyreCard = $('hud-tyre-card');
    tyreCard.classList.toggle('warn', tyreHealth < 65 && tyreHealth >= 35);
    tyreCard.classList.toggle('urgent', tyreHealth < 35);

    // Joker race: no fuel or tyre wear, so the consumables make way for the
    // joker card — and a joker still owed when the host calls the car in
    // (its last chance before the flag) gets the big BOX alert.
    const joker = data.session.type === 'race' ? data.joker : null;
    // A pursuit has no fuel or tyre wear either: its readout sits in the
    // race panel instead.
    const chase = data.session.type === 'race' && !!data.session.pursuit;
    this.pursuitHud.update(data.pursuit ?? null);
    setStyle(fuelCard, 'display', joker || chase ? 'none' : '');
    setStyle(tyreCard, 'display', joker || chase ? 'none' : '');
    const jokerCard = $('hud-joker-card');
    setStyle(jokerCard, 'display', joker ? '' : 'none');
    const jokerCalled = joker === 'todo' && data.pitRequest && !data.inPit;
    if (joker) {
      const jokerEl = $('hud-joker');
      setText(jokerEl, joker === 'done' ? 'PIT DONE' : '1 PIT TO GO');
      setStyle(jokerEl, 'color', joker === 'done' ? 'var(--green)' : jokerCalled ? 'var(--red)' : 'var(--amber)');
      const jokerBar = $('hud-joker-bar');
      setStyle(jokerBar, 'width', joker === 'done' ? '100%' : '0%');
      setStyle(jokerBar, 'background', 'var(--green)');
      jokerCard.classList.toggle('warn', joker === 'todo' && !jokerCalled);
      jokerCard.classList.toggle('urgent', jokerCalled);
    }

    const lowFuel = !joker && fuel < 22;
    const wornTyres = !joker && tyreHealth < 35;
    const needsPit = !data.inPit && data.pitTimer <= 0 && !data.pitRequest && (lowFuel || wornTyres);
    const alert = $('hud-pit-alert');
    setStyle(alert, 'display', needsPit || jokerCalled ? '' : 'none');
    if (jokerCalled) {
      setText($('hud-pit-alert-detail'), '1 pit to go — you are called in this lap!');
    } else if (needsPit) {
      setText($('hud-pit-alert-detail'), lowFuel && wornTyres
        ? 'Fuel and tyres are gone — pit NOW!'
        : lowFuel ? 'Fuel is critical — pit this lap!' : 'Tyres are worn — pit this lap!');
    }

    // The jump-start verdict stays up for the whole light sequence — the
    // demoted driver must see why they are suddenly at the back.
    const jumped = data.jumpStart
      && data.session.phase === 'countdown' && data.session.type === 'race';
    setStyle($('hud-jump-alert'), 'display', jumped ? '' : 'none');
    if (jumped) {
      setText(this.hudById('hud-jump-detail'), data.session.pursuit
        ? 'You moved before lights out — your slot has been set back towards your chaser. Hold on until the lights go out.'
        : "You moved before lights out — you've been sent to the back of the grid. Hold on until the lights go out.");
    }

    const pit = $('hud-pit');
    setText(pit, data.pitTimer > 0
      ? 'PIT STOP — hit the crew dial to leave'
      : data.pitLineHint ? 'BOX LANE — press lane change for box line 2'
      : jokerCalled ? '1 PIT TO GO — the car turns into the box by itself'
      : data.pitRequest ? 'BOX THIS LAP — hold lane change at the pit line'
        : data.inPit ? 'BOX LANE — speed limited'
          : needsPit ? 'BOX, BOX — hold lane change at the pit line'
            : joker === 'todo' && data.session.phase === 'running'
              ? '1 PIT TO GO — hold lane change at the pit line on any lap' : '');
    pit.classList.toggle('urgent', needsPit || jokerCalled);
    setText($('hud-net'), data.netStatus);

    const corner = $('hud-corner');
    if (data.deslotted) setText(corner, '');
    else if (isFinite(data.cornerLimit) && data.speed > data.cornerLimit * 0.86) {
      setText(corner, `⚠ CORNER — LIFT OFF (target ${Math.round(data.cornerLimit * 3.6)} km/h)`);
    } else setText(corner, '');

    const deslot = $('hud-deslot');
    setText(deslot, data.spectating
      ? 'SITTING OUT — you were not READY when the grid timer ran out. You are back for the next session.'
      : data.deslotted
      ? 'DESLOTTED — hold on, the marshal is coming…'
      : data.penalties > 0 ? `Penalties +${data.penalties.toFixed(0)}s` : '');

    const next = $('hud-next-change');
    if (data.nextLaneChange) {
      // Lane numbers grow toward the driver's left (+lateral is the left of
      // the direction of travel), so a +1 switch steers left.
      const arrow = data.nextLaneChange.dir === 0 ? '⇄' : data.nextLaneChange.dir > 0 ? '←' : '→';
      setText(next, `${arrow} ${Math.round(data.nextLaneChange.distance)} m`);
      setStyle(next, 'color', data.nextLaneChange.distance < 40 ? 'var(--amber)' : '');
    } else {
      setText(next, '—');
      setStyle(next, 'color', '');
    }

    const viewLabel = data.cameraMode === 'driver' ? 'Cockpit' : data.cameraMode === 'follow' ? 'Follow' : 'Overview';
    this.hudAll<HTMLButtonElement>('[data-hud="camera"]').forEach((btn) => {
      setText(btn, btn.classList.contains('mobile-follow')
        ? (data.cameraMode === 'driver' ? 'COCKPIT VIEW' : data.cameraMode === 'follow' ? 'FOLLOW VIEW' : 'OVERVIEW')
        : `View: ${viewLabel}`);
      btn.classList.toggle('active-mode', data.cameraMode !== 'overview');
    });
    // The way back into the editor exists only during an editor test drive.
    this.hudAll<HTMLButtonElement>('[data-hud="edit-track"]').forEach((btn) => {
      setStyle(btn, 'display', data.testingCustom ? '' : 'none');
    });
    const pad = this.hudById('ctrl-pad');
    if (pad) setText(pad, data.gamepadConnected ? '🎮 Controller connected' : '⌨ Keyboard + mouse');
    this.hudById('hud-controls-card')?.classList.toggle('pad-on', !!data.gamepadConnected);
    const soundBtn = this.hudAll<HTMLButtonElement>('[data-hud="sound"]')[0];
    if (soundBtn) setText(soundBtn, data.soundEnabled ? 'Sound: On' : 'Sound: Off');

    this.hudAll<HTMLButtonElement>('[data-hud="safety"]').forEach((btn) => {
      setStyle(btn, 'display', data.safety.enabled && data.role !== 'guest' ? '' : 'none');
    });

    this.updateLapBanner(data, currentLap);
    this.updateReactions(data);

    // The standings table is the costliest part of the HUD: rebuild it at
    // most ~8 times a second, never while hidden (phones), and only when
    // its markup actually changed.
    const now = performance.now();
    if (now - this.standingsAt >= 125 && !document.documentElement.classList.contains('mobile-ui')) {
      this.standingsAt = now;
      this.renderStandings(data);
    }

    this.syncToasts(data.events);
    this.stackCenterBanners();
  }

  private standingsAt = -Infinity;
  private standingsHtml = '';

  private renderStandings(data: HUDData): void {
    const html = data.standings.map((s) => `
      <div class="stand-row ${s.prefix === 'me' ? 'me' : ''} ${s.out ? 'out' : ''}">
        <span class="pos">${s.position}</span>
        <span class="dot" style="background:${hex(CAR_COLORS[s.colorIndex % CAR_COLORS.length])}"></span>
        <span class="nm">${esc(s.name)}${s.prefix === 'me' ? ' (you)' : ''}</span>
        ${s.out ? '<span class="out-tag" title="Caught — out of the pursuit">OUT</span>' : ''}
        ${data.session.type === 'race' && !s.out ? pushTowerTag(s, data.session.pushToPass) : ''}
        ${s.jokerDone !== undefined ? `<span class="jk ${s.jokerDone ? 'done' : ''}" title="${s.jokerDone ? 'Joker lap: pit done' : 'Joker lap: 1 pit to go'}">J</span>` : ''}
        ${s.gap ? `<span class="gap ${s.gap === 'Leader' || s.gap === 'Fastest' ? 'lead' : ''}">${esc(s.gap)}</span>` : ''}
        <span class="lap">L${data.totalLaps > 0 ? Math.min(Math.max(1, s.lap), data.totalLaps) : Math.max(1, s.lap)}${data.totalLaps > 0 && data.session.type === 'race' ? `/${data.totalLaps}` : ''} · ${formatTime(s.bestLap)}${s.ping !== undefined ? ` · <span class="ping ${s.ping > 150 ? 'bad' : ''}">${Math.round(s.ping)}ms</span>` : ''}</span>
      </div>`).join('');
    if (html === this.standingsHtml) return;
    this.standingsHtml = html;
    this.hudById('hud-standings').innerHTML = html;
  }

  /** HUD elements by id, looked up once (the HUD markup is built once). */
  private hudEls = new Map<string, HTMLElement>();
  private readonly hudById = <T extends HTMLElement = HTMLElement>(id: string): T => {
    let el = this.hudEls.get(id);
    if (!el || !el.isConnected) {
      el = this.hud.querySelector<HTMLElement>(`#${id}`)!;
      if (el) this.hudEls.set(id, el);
    }
    return el as T;
  };

  /** HUD element lists by selector, looked up once. */
  private hudLists = new Map<string, HTMLElement[]>();
  private hudAll<T extends HTMLElement = HTMLElement>(selector: string): T[] {
    let list = this.hudLists.get(selector);
    if (!list || list.some((el) => !el.isConnected)) {
      list = [...this.hud.querySelectorAll<HTMLElement>(selector)];
      this.hudLists.set(selector, list);
    }
    return list as T[];
  }

  /** Race panel timing: the lap under way, the last and best laps, and the
   * best (purple when it is the fastest of the session). */
  private updateLapTimes(data: HUDData): void {
    const $ = this.hudById;
    const running = data.session.phase === 'running';
    // The current lap's clock restarts whenever the lap count ticks over.
    const key = `${data.session.type}:${data.session.startTime ?? ''}:${data.lap}`;
    if (key !== this.lapClockKey || data.session.clock < this.lapClockStart) {
      this.lapClockKey = key;
      this.lapClockStart = data.session.clock;
    }
    const finished = data.session.type === 'race' && data.totalLaps > 0 && data.lap > data.totalLaps;
    setText($('hud-cur-lap'), running && !data.spectating && !finished
      ? formatTime(Math.max(0, data.session.clock - this.lapClockStart)) : '--:--.---');

    const fastest = data.standings.filter((s) => s.bestLap > 0).sort((a, b) => a.bestLap - b.bestLap)[0];
    const last = $('hud-last-lap');
    setText(last, formatTime(data.lastLap));
    // F1 colours: purple for the session's fastest lap, green for a personal best.
    const lastIsBest = data.lastLap > 0 && Math.abs(data.lastLap - data.bestLap) < 1e-6;
    setClass(last, lastIsBest && fastest?.prefix === 'me' ? 'purple' : lastIsBest ? 'green' : '');
    const best = $('hud-best');
    setText(best, formatTime(data.bestLap));
    setClass(best, data.bestLap > 0 && fastest?.prefix === 'me' ? 'purple' : '');

    const pos = $('hud-pos-big');
    const html = data.spectating ? '' : `<small>POS</small><b>P${data.position}</b><span>/${data.carCount}</span>`;
    if (pos.innerHTML !== html) pos.innerHTML = html;
  }

  private lapClockKey = '';
  private lapClockStart = 0;

  /** Whether the big lap counter is on screen. */
  private lapBannerLive(data: HUDData): boolean {
    return (data.session.phase === 'running' || data.session.phase === 'finished')
      && !data.spectating && !data.timeTrial;
  }

  /** The big lap counter under the session name: everyone can see at a
   * glance which lap they are on, and the last one stands out. */
  private updateLapBanner(data: HUDData, currentLap: number): void {
    const el = this.hudById('hud-lap-big');
    const live = this.lapBannerLive(data);
    setStyle(el, 'display', live ? '' : 'none');
    if (!live) return;
    const race = data.session.type === 'race';
    const chase = race ? data.session.pursuit : undefined;
    if (chase) {
      // Pursuit: the race's own lap count up to the lap limit.
      const lap = Math.min(chase.lapLimit, Math.max(1, chase.lap));
      const over = chase.winner !== undefined;
      const last = !over && chase.lap >= chase.lapLimit;
      const text = over ? 'FINISHED' : last ? 'FINAL LAP' : `LAP <b>${lap}</b><span>/${chase.lapLimit}</span>`;
      if (el.innerHTML !== text) el.innerHTML = text;
      el.classList.toggle('final', last);
      el.classList.toggle('finished', over);
      return;
    }
    const me = data.standings.find((s) => s.prefix === 'me');
    const finished = race && data.totalLaps > 0 && (me?.lap ?? 0) > data.totalLaps;
    const final = race && !finished && data.totalLaps > 0 && currentLap === data.totalLaps && data.lap >= 1;
    const html = finished ? 'FINISHED'
      : final ? 'FINAL LAP'
        : race && data.totalLaps > 0 ? `LAP <b>${currentLap}</b><span>/${data.totalLaps}</span>`
          : `LAP <b>${currentLap}</b>`;
    if (el.innerHTML !== html) el.innerHTML = html;
    el.classList.toggle('final', final);
    el.classList.toggle('finished', finished);
  }

  /** Lights-out reaction times, shown for a few seconds after the start. */
  private updateReactions(data: HUDData): void {
    const el = this.hudById('hud-reactions');
    const list = data.session.reactions ?? [];
    // Phones have no room for the whole grid's times over the track: they
    // get a one-line chip with the player's own time, and for less long.
    const mobile = document.documentElement.classList.contains('mobile-ui');
    const sorted = [...list].sort((a, b) => a.time - b.time);
    const shown = mobile
      ? sorted.filter((r) => data.standings.find((c) => c.id === r.carId)?.prefix === 'me')
      : sorted;
    const show = data.session.type === 'race' && data.session.phase === 'running'
      && data.session.clock < (mobile ? 3 : 5) && shown.length > 0;
    setStyle(el, 'display', show ? '' : 'none');
    if (!show) return;
    if (mobile) {
      const r = shown[0];
      const rank = sorted.indexOf(r) + 1;
      const html = `<h4>Reaction</h4><div class="react-row me"><span class="t">${r.jump ? '<em>JUMP</em> ' : ''}${r.time.toFixed(3)} s</span>`
        + `<span class="nm">&nbsp;· ${rank}/${sorted.length}</span></div>`;
      if (el.innerHTML !== html) el.innerHTML = html;
      return;
    }
    const rows = sorted.map((r) => {
      const s = data.standings.find((c) => c.id === r.carId);
      if (!s) return '';
      const me = s.prefix === 'me';
      return `<div class="react-row ${me ? 'me' : ''}">
        <span class="dot" style="background:${hex(CAR_COLORS[s.colorIndex % CAR_COLORS.length])}"></span>
        <span class="nm">${esc(s.name)}${me ? ' (you)' : ''}</span>
        <span class="t">${r.jump ? '<em>JUMP</em> ' : ''}${r.time.toFixed(3)} s</span>
      </div>`;
    }).join('');
    const html = `<h4>Reaction time</h4>${rows}`;
    if (el.innerHTML !== html) el.innerHTML = html;
  }

  private lastStack = 0;
  /**
   * The centre column (session clock, start lights, jump verdict, READY
   * gate, safety car, pit call) has fixed CSS heights, but the clock grows
   * with weekend chips or a time-trial delta, and several banners can be up
   * at once. Push each visible one below the one above it so they never
   * cover each other — on a phone there is no slack between them.
   */
  private stackCenterBanners(): void {
    const now = performance.now();
    if (now - this.lastStack < 150) return;
    this.lastStack = now;
    const ids = ['hud-start-lights', 'hud-reactions', 'hud-jump-alert', 'hud-ready', 'hud-safety-banner', 'hud-pursuit-banner', 'hud-drs-flag', 'hud-pit-alert'];
    if (document.documentElement.classList.contains('mobile-ui')) {
      // The grip gauge sits lowest, right on top of the lap panel.
      this.stackCenterBannersUp([...ids, 'hud-grip']);
      return;
    }
    // Centre banners start under the top button row (the race panel now
    // sits on the left, out of their way).
    const session = this.hudAll<HTMLElement>('.hud-top')[0];
    if (!session) return;
    const origin = this.hud.getBoundingClientRect().top;
    let floor = session.getBoundingClientRect().bottom - origin;
    for (const id of ids) {
      const el = this.hudById(id);
      if (!el) continue;
      setStyle(el, 'top', '');
      setStyle(el, 'bottom', '');
      if (el.style.display === 'none') continue;
      const rect = el.getBoundingClientRect();
      const top = rect.top - origin;
      const gap = 6;
      if (top < floor + gap) {
        setStyle(el, 'top', `${Math.round(parseFloat(getComputedStyle(el).top) + (floor + gap - top) / uiZoom())}px`);
        floor += gap + rect.height;
      } else {
        floor = top + rect.height;
      }
    }
  }

  /**
   * Phones: the race panel sits at the bottom centre and the banners stack
   * upwards from it (the first id ends up highest), keeping the view ahead
   * of the car clear.
   */
  private stackCenterBannersUp(ids: string[]): void {
    const panel = this.hudById('hud-race-panel');
    if (!panel) return;
    const hudRect = this.hud.getBoundingClientRect();
    const gap = 6;
    let ceiling = panel.getBoundingClientRect().top;
    for (const id of [...ids].reverse()) {
      const el = this.hudById(id);
      if (!el) continue;
      setStyle(el, 'top', '');
      setStyle(el, 'bottom', '');
      if (el.style.display === 'none') continue;
      const rect = el.getBoundingClientRect();
      // Correct for transforms (the start lights are scaled): move the CSS
      // bottom by however far the drawn box is from where it should be.
      const cssBottom = parseFloat(getComputedStyle(el).bottom) || 0;
      // Rects are screen pixels; CSS offsets are in the zoomed UI's pixels.
      const zoom = uiZoom();
      const bottom = cssBottom + (rect.bottom - (ceiling - gap)) / zoom;
      setStyle(el, 'bottom', `${Math.round(Math.min(bottom, (hudRect.height - rect.height) / zoom))}px`);
      ceiling = ceiling - gap - rect.height;
    }
  }

  /** Weekend progress chips: the live stage glows, finished stages tick off. */
  private updateWeekendChips(weekend: HUDData['weekend']): void {
    const chips = this.hudById('hud-weekend');
    if (!chips) return;
    setStyle(chips, 'display', weekend.active ? '' : 'none');
    if (!weekend.active) return;
    const order: WeekendStage[] = ['practice', 'qualifying', 'grid', 'race'];
    const current = order.indexOf(weekend.stage ?? 'done');
    this.hudAll<HTMLElement>('#hud-weekend [data-stage]').forEach((chip) => {
      const stage = order.indexOf(chip.dataset.stage as WeekendStage);
      chip.classList.toggle('active', stage === current);
      chip.classList.toggle('done', stage < current);
    });
  }

  /** The READY gate of a weekend practice or grid stage. */
  private updateReadyBar(ready: HUDData['weekend']['ready']): void {
    const bar = this.hudById('hud-ready');
    if (!bar) return;
    setStyle(bar, 'display', ready ? '' : 'none');
    if (!ready) return;
    const count = this.hudById('hud-ready-count');
    if (count) setText(count, `${ready.readyCount}/${ready.humans} READY`);
    const btn = this.hudById<HTMLButtonElement>('hud-ready-btn');
    if (btn) {
      setText(btn, ready.youReady ? 'READY ✓' : 'READY');
      btn.classList.toggle('armed', ready.youReady);
    }
    const auto = this.hudById('hud-ready-auto');
    if (auto) setText(auto, ready.autoIn != null ? `auto in ${Math.max(0, Math.ceil(ready.autoIn))}s` : '');
  }

  /** Keep the grid-stage results modal's READY button and status in sync. */
  private syncWeekendModal(ready: NonNullable<HUDData['weekend']['ready']>): void {
    const btn = this.modalHost.querySelector<HTMLButtonElement>('#modal-ready-btn');
    if (!btn) return;
    btn.textContent = ready.youReady ? 'READY ✓' : 'READY — LIGHTS ON';
    btn.classList.toggle('armed', ready.youReady);
    const status = this.modalHost.querySelector<HTMLElement>('#modal-ready-status');
    if (status) {
      status.textContent = ready.readyCount >= ready.humans
        ? 'All drivers ready — lights coming on!'
        : `${ready.readyCount}/${ready.humans} drivers ready — the race starts when everyone is ready${ready.autoIn != null ? ` (auto in ${Math.max(0, Math.ceil(ready.autoIn))}s)` : ''}`;
    }
  }

  private syncToasts(events: GameEvent[]): void {
    const current = new Set(events.map((e) => e.id));
    for (const [id, el] of this.toastEls) {
      if (!current.has(id)) { el.remove(); this.toastEls.delete(id); }
    }
    for (const e of events) {
      if (this.toastEls.has(e.id)) continue;
      const el = document.createElement('div');
      el.className = `toast ${e.kind}`;
      el.textContent = e.text;
      this.toastHost.appendChild(el);
      this.toastEls.set(e.id, el);
    }
  }

  toast(text: string, kind: GameEvent['kind'] = 'info'): void {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = text;
    this.toastHost.appendChild(el);
    window.setTimeout(() => el.remove(), 5000);
  }

  // ---------- Modals ----------

  private openModal(html: string): HTMLElement {
    this.closeModal();
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `<div class="modal">${html}</div>`;
    this.modalHost.appendChild(backdrop);
    return backdrop;
  }

  closeModal(): void {
    this.modalHost.innerHTML = '';
  }

  /** Weekend grid-stage ready button + live status for the results modal. */
  private weekendActions(weekend: WeekendReadyInfo): string {
    return `
      <div class="weekend-ready">
        <div class="modal-ready-status" id="modal-ready-status">${
          weekend.readyCount >= weekend.humans
            ? 'All drivers ready — lights coming on!'
            : `${weekend.readyCount}/${weekend.humans} drivers ready — the race starts when everyone is ready${weekend.autoIn != null ? ` (auto in ${Math.max(0, Math.ceil(weekend.autoIn))}s)` : ''}`
        }</div>
        <button class="btn primary ${weekend.youReady ? 'armed' : ''}" id="modal-ready-btn" data-modal="ready">${
          weekend.youReady ? 'READY ✓' : 'READY — LIGHTS ON'
        }</button>
      </div>`;
  }

  /** Weekend grid-stage ready info shown inside the results modal. */
  showResults(
    rows: ResultRow[],
    type: SessionState['type'],
    localId: number,
    weekend?: WeekendReadyInfo,
    extra: ResultsExtra = {},
  ): void {
    const next = type === 'practice' ? 'qualifying' : type === 'qualifying' ? 'race' : null;
    const title = weekend ? 'Qualifying — the starting grid' : `${type} results`;
    const modal = this.openModal(`
      <div class="modal-head"><h2>${esc(title)}</h2><button class="btn ghost small" data-modal="close">Close</button></div>
      ${statsTabsHtml(resultTabs(rows, type, localId))}
      ${extra.html ?? ''}
      <div class="modal-actions">
        ${weekend ? this.weekendActions(weekend)
        : extra.hideNext ? ''
        : next ? `<button class="btn primary" data-modal="next">Start ${next}</button>`
        : '<button class="btn primary" data-modal="again">Race again</button>'}
        ${(extra.buttons ?? []).map((b) => `<button class="btn ${b.primary ? 'primary' : ''}" data-extra="${esc(b.action)}">${esc(b.label)}</button>`).join('')}
        ${weekend ? '' : '<button class="btn" data-modal="menu">Back to menu</button>'}
      </div>`);
    modal.querySelectorAll<HTMLButtonElement>('[data-modal]').forEach((btn) => {
      btn.onclick = () => {
        const a = btn.dataset.modal!;
        if (a === 'close') this.closeModal();
        else if (a === 'ready') this.emit('ready');
        else if (a === 'next') { this.closeModal(); this.emit(next === 'race' ? 'race' : 'qualifying'); }
        else if (a === 'again') { this.closeModal(); this.emit('race'); }
        else { this.closeModal(); this.emit('open-menu'); }
      };
    });
    modal.querySelectorAll<HTMLButtonElement>('[data-extra]').forEach((btn) => {
      btn.onclick = () => this.emit(btn.dataset.extra!);
    });
    bindStatsTabs(modal);
  }

  showLapTimes(cars: import('../core/types').CarVisual[], localId: number, bestSectors?: number[]): void {
    const rows = [...cars].sort((a, b) => a.position - b.position).map((c) => {
      const laps = c.laps.length
        ? c.laps.map((t, i) => `<span class="lap-chip">L${i + 1} ${formatTime(t)}</span>`).join('')
        : '<span class="hint">No completed laps</span>';
      return `<div class="lap-row ${c.id === localId ? 'me' : ''}">
        <div><b>P${c.position} ${esc(c.name)}</b> <span class="hint">best ${formatTime(c.bestLap)} · last ${formatTime(c.lastLap)}</span></div>
        <div class="lap-chips">${laps}</div>
        ${lapSectorsHtml(c, bestSectors)}
      </div>`;
    }).join('');
    const modal = this.openModal(`
      <div class="modal-head"><h2>Lap Times</h2><button class="btn ghost small" data-modal="close">Close</button></div>
      ${rows || '<p class="hint">No cars on track yet.</p>'}`);
    modal.querySelectorAll<HTMLButtonElement>('[data-modal]').forEach((b) => { b.onclick = () => this.closeModal(); });
  }

  /** In-game reference so players always know which key/button does what. */
  showControls(gamepadConnected = false, keysNote = ''): void {
    // On a touch screen the on-screen controls are what the player has, so
    // they lead the table instead of trailing the keyboard bindings.
    const touchFirst = document.documentElement.classList.contains('mobile-ui');
    const touchRow = '<tr><td>Touch screens</td><td>Hold the THROTTLE pedal for full power (or slide it for analog power — Settings); hold LANE CHANGE (also the box) and HORN; VIEW and ZOOM buttons</td><td>Two fingers pan, pinch zooms</td></tr>';
    const modal = this.openModal(`
      <div class="modal-head"><h2>Controls</h2><button class="btn ghost small" data-modal="close">Close</button></div>
      ${keysNote ? `<p class="hint"><b>Your keys:</b> ${esc(keysNote)} — change them under Settings.</p>` : ''}
      <p class="hint">The on-screen throttle gives full power while held; switch it to Slide under Settings for analog control by finger height. The gamepad trigger is always analog. Like a real slot car there is no brake: lifting off is how you slow down.</p>
      <table class="controls-table">
        <thead><tr><th>Action</th><th>Keyboard / mouse</th><th>Controller</th></tr></thead>
        <tbody>
          ${touchRow && touchFirst ? touchRow : ''}
          ${CONTROLS.map((c) => `<tr><td>${esc(c.action)}</td><td>${esc(c.keyboard)}</td><td>${controllerCell(c)}</td></tr>`).join('')}
          ${touchFirst ? '' : touchRow}
        </tbody>
      </table>
      <p class="hint">Hold the lane-change button: the car switches at the next lane-change point, where a slot branch line crosses between the lanes — a single branch switches one way, a crossed pair switches both ways. The box lane is just another lane: hold the same button at the painted pit-entry line and the branch takes you into the box — from any lane, even beside another car. It merges back automatically at the end. Press lane change again before the branch just after the box entry to take the second box line. While stopped in the box, stop the pit-crew dial's pointer in the green (lane change or tap) to shorten the stop. Cars in the same lane cannot pass each other.</p>
      <p class="hint">Watch the FUEL and TYRES cards (bottom right; top left on a phone) — when either runs low a large BOX, BOX! warning appears in the middle of the screen. If you come off, the marshal puts you back on after a moment — just wait. On a phone or tablet keep the device in landscape. In the cockpit view the camera is fixed inside your driver's helmet: the car stays still in the picture and the world moves around it.</p>
      <div class="modal-actions"><button class="btn primary" data-modal="close">Got it</button></div>
      <div class="hint" style="margin-top:10px">${gamepadConnected ? '🎮 Controller detected.' : 'No controller detected — connect a gamepad and press a button to enable it.'}</div>`);
    modal.querySelectorAll<HTMLButtonElement>('[data-modal]').forEach((b) => { b.onclick = () => this.closeModal(); });
  }

  showLibrary(builtin: MapDefinition[], custom: MapDefinition[]): void {
    const row = (m: MapDefinition, isCustom: boolean) => `
      <div class="library-row">
        <div class="grow"><b>${esc(m.name)}</b><div class="hint">${esc(m.author)} · ${m.laneCount} lanes · ${m.theme}${m.description ? ` — ${esc(m.description)}` : ''}</div></div>
        <button class="btn small" data-load="${esc(m.id)}">Load</button>
        <button class="btn small" data-share="${esc(m.id)}" title="Copy a link that opens this circuit">Share link</button>
        ${isCustom ? `<button class="btn small" data-edit="${esc(m.id)}">Edit</button>
        <button class="btn small" data-export="${esc(m.id)}">Export</button>
        <button class="btn small danger" data-delete="${esc(m.id)}">Delete</button>` : `<button class="btn small" data-copy="${esc(m.id)}" title="Open a copy in the Track Editor — the original stays as it is">Edit a copy</button>`}
      </div>`;
    const modal = this.openModal(`
      <div class="modal-head"><h2>Track Library</h2><button class="btn ghost small" data-modal="close">Close</button></div>
      <h3 class="menu-section-title">Built-in circuits</h3>${builtin.map((m) => row(m, false)).join('')}
      <h3 class="menu-section-title">Your tracks</h3>${custom.length ? custom.map((m) => row(m, true)).join('') : '<p class="hint">No saved tracks yet — open the Track Editor to build one.</p>'}
      <div class="modal-actions">
        <button class="btn primary" data-modal="new">New track</button>
        <button class="btn" data-modal="import">Import JSON file</button>
        <input type="file" id="import-file" accept=".json,application/json" hidden />
      </div>`);
    modal.querySelectorAll<HTMLButtonElement>('[data-load]').forEach((b) => { b.onclick = () => this.emit('select-map', b.dataset.load); });
    modal.querySelectorAll<HTMLButtonElement>('[data-edit]').forEach((b) => { b.onclick = () => this.emit('edit-map', b.dataset.edit); });
    modal.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((b) => { b.onclick = () => this.emit('copy-map', b.dataset.copy); });
    modal.querySelectorAll<HTMLButtonElement>('[data-share]').forEach((b) => { b.onclick = () => this.emit('share-map', b.dataset.share); });
    modal.querySelectorAll<HTMLButtonElement>('[data-export]').forEach((b) => { b.onclick = () => this.emit('export-map', b.dataset.export); });
    modal.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((b) => { b.onclick = () => this.emit('delete-map', b.dataset.delete); });
    modal.querySelectorAll<HTMLButtonElement>('[data-modal]').forEach((b) => {
      b.onclick = () => {
        if (b.dataset.modal === 'close') this.closeModal();
        else if (b.dataset.modal === 'new') this.emit('open-editor');
        else (modal.querySelector('#import-file') as HTMLInputElement).click();
      };
    });
    (modal.querySelector('#import-file') as HTMLInputElement).onchange = async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;
      this.emit('import-map-file', file);
    };
  }

  showNetwork(
    role: 'host' | 'guest', peers: string[], useStun = true,
    prefill: { invite?: string; room?: string; pin?: string } = {},
  ): void {
    this.netPeers = peers.length;
    // A fresh session starts with a fresh log, not messages from an old one.
    this.netLog = '';
    const prefillInvite = prefill.invite;
    // Arriving with a manual invite: show the manual flow straight away.
    const manualOpen = prefillInvite ? 'open' : '';
    const modal = this.openModal(`
      <div class="modal-head"><h2>${role === 'host' ? 'Host a race' : 'Join a race'}</h2><button class="btn ghost small" data-modal="close">Close</button></div>
      <p class="hint" style="margin-bottom:8px">Direct peer-to-peer — the free PeerJS service only introduces the two browsers; the race itself runs between you.${role === 'host' ? ' Friends can join at any time — even in the middle of a race, they start from the pit lane. The race keeps running while this panel is open.' : ''}</p>
      <label class="hint" style="display:flex;gap:8px;align-items:center;margin-bottom:16px">
        <input type="checkbox" id="net-stun" ${useStun ? 'checked' : ''} /> Use STUN / TURN (needed across different networks — turn off for a local network)
      </label>
      <div class="net-grid">
        ${role === 'host' ? `
        <div class="net-panel">
          <h3>Your room</h3>
          <div class="room-code" id="net-room-code">······</div>
          <input type="text" id="net-room-link" readonly placeholder="Opening a room…" />
          <button class="btn primary" data-net="copy-room">Copy invite link</button>
          <p class="hint" style="margin-top:8px">Send the link — opening it joins your race. Or friends press <b>Join Multiplayer</b> and type the code. One code works for every driver.</p>
          <label class="hint" style="display:flex;gap:8px;align-items:center;margin-top:8px">
            Room PIN <input type="text" id="net-pin" maxlength="12" autocomplete="off" spellcheck="false"
              placeholder="none" value="${esc(prefill.pin ?? '')}" style="width:8em" />
          </label>
          <p class="hint">Optional. Drivers are asked for it when they join; spectators too.</p>
          <details class="net-manual" ${manualOpen}>
            <summary>Manual link (no server, for when the room service is down)</summary>
            <h3>1 · Invite a player</h3>
            <button class="btn small" data-net="invite">Create invite link</button>
            <textarea id="net-offer" placeholder="The invite link appears here, already copied — just send it to your friend" readonly></textarea>
            <button class="btn small" data-net="copy-offer">Copy link</button>
            <h3>2 · Paste their reply</h3>
            <textarea id="net-answer" placeholder="Paste the reply link your friend sends back — it connects automatically"></textarea>
            <button class="btn small" data-net="accept">Connect player</button>
          </details>
        </div>` : `
        <div class="net-panel">
          <h3>Room code</h3>
          <input type="text" id="net-room" class="room-input" maxlength="80" autocomplete="off" spellcheck="false"
            placeholder="ABC123" value="${esc(prefill.room ?? '')}" />
          <button class="btn primary" data-net="join-room">Join room</button>
          <p class="hint" style="margin-top:8px">Type the host's 6-character code, or paste their invite link.</p>
          <details class="net-manual" ${manualOpen}>
            <summary>Manual link (no server)</summary>
            <h3>1 · Paste the host's invite link</h3>
            <textarea id="net-offer" placeholder="Paste the invite link here — the reply is generated automatically">${esc(prefillInvite ?? '')}</textarea>
            <button class="btn small" data-net="answer">Generate reply link</button>
            <h3>2 · Send this back to the host</h3>
            <textarea id="net-answer" placeholder="The reply link appears here, already copied — send it to the host" readonly></textarea>
            <button class="btn small" data-net="copy-answer">Copy reply link</button>
          </details>
        </div>`}
        <div class="net-panel">
          <h3>Session status</h3>
          <div class="peer-list" id="net-peers">${peers.map((p) => `<span class="peer-chip">${esc(p)}</span>`).join('') || '<span class="hint">No players connected yet</span>'}</div>
          <div class="net-log" id="net-log">${esc(this.netLog)}</div>
          <div class="modal-actions"><button class="btn danger" data-net="leave">Leave session</button></div>
        </div>
      </div>`);
    modal.querySelectorAll<HTMLButtonElement>('[data-modal]').forEach((b) => { b.onclick = () => this.closeModal(); });
    (modal.querySelector('#net-stun') as HTMLInputElement).onchange = (e) => {
      this.emit('set-stun', (e.target as HTMLInputElement).checked);
    };
    const pinInput = modal.querySelector('#net-pin') as HTMLInputElement | null;
    if (pinInput) pinInput.onchange = () => { this.emit('set-room-pin', pinInput.value.trim()); };
    const offer = modal.querySelector('#net-offer') as HTMLTextAreaElement | null;
    const answer = modal.querySelector('#net-answer') as HTMLTextAreaElement | null;

    /** Clipboard writes can fail outside a fresh user gesture; never fatal. */
    const tryCopy = async (text: string): Promise<boolean> => {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        return false;
      }
    };

    // Guest: whatever invite text is in the box becomes a reply link.
    const autoAnswer = async (): Promise<void> => {
      const inviteText = offer?.value.trim() ?? '';
      if (!inviteText) throw new Error('Paste the invite link first');
      const reply = String(await this.emit('guest-answer', inviteText));
      if (answer) answer.value = reply;
      const copied = await tryCopy(reply);
      this.setNetLog(copied
        ? 'Reply link copied — send it back to the host.'
        : 'Reply link ready — press "Copy reply link" and send it to the host.');
    };
    const showError = (err: unknown): void => {
      this.setNetLog(`Error: ${(err as Error).message}`, true);
      this.toast((err as Error).message, 'warn');
    };

    // ---- Rooms ----
    const roomInput = modal.querySelector('#net-room') as HTMLInputElement | null;
    const roomLinkBox = modal.querySelector('#net-room-link') as HTMLInputElement | null;
    let joining = false;
    const joinRoom = async (): Promise<void> => {
      const text = roomInput?.value.trim() ?? '';
      if (!text) throw new Error('Type the room code first');
      if (joining) return;
      joining = true;
      this.setNetLog('Looking for the room…');
      try {
        await this.emit('guest-join-room', text);
        this.setNetLog('Connected to host — waiting for your car assignment.');
      } finally {
        joining = false;
      }
    };
    if (role === 'host') {
      this.setNetLog('Opening a room…');
      (async () => {
        const room = await this.emit('host-room') as { code: string; link: string } | null;
        if (!room || !modal.isConnected) return;
        const codeEl = modal.querySelector('#net-room-code');
        if (codeEl) codeEl.textContent = room.code;
        if (roomLinkBox) roomLinkBox.value = room.link;
        this.setNetLog(`Room ${room.code} is open — send the invite link to your friends.`);
      })().catch(showError);
    } else if (roomInput) {
      roomInput.addEventListener('paste', () => window.setTimeout(() => {
        joinRoom().catch(showError);
      }, 0));
      roomInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') joinRoom().catch(showError);
      });
      // Arriving via a room link: connect without a single click.
      if (prefill.room) joinRoom().catch(showError);
      else if (!prefillInvite) roomInput.focus();
    }

    // A paste is all it takes: the reply is generated / the player connects
    // without touching another button. The buttons below remain as a fallback
    // for drag-and-drop or typed input.
    if (role === 'host') {
      answer?.addEventListener('paste', () => window.setTimeout(async () => {
        const text = answer.value.trim();
        if (!text) return;
        try {
          await this.emit('host-accept', text);
          if (answer) answer.value = '';
          this.setNetLog('Player connected.');
        } catch (err) {
          showError(err);
        }
      }, 0));
    } else {
      offer?.addEventListener('paste', () => window.setTimeout(async () => {
        if (!offer.value.trim()) return;
        try {
          await autoAnswer();
        } catch (err) {
          showError(err);
        }
      }, 0));
      // Arriving via a shared invite link: no paste needed at all.
      if (prefillInvite) autoAnswer().catch(showError);
    }

    modal.querySelectorAll<HTMLButtonElement>('[data-net]').forEach((b) => {
      b.onclick = async () => {
        try {
          switch (b.dataset.net) {
            case 'invite': {
              if (offer) offer.value = String(await this.emit('host-invite'));
              const copied = offer ? await tryCopy(offer.value) : false;
              this.setNetLog(copied
                ? 'Invite link copied — send it to your friend.'
                : 'Invite link ready — press "Copy link" and send it to your friend.');
              break;
            }
            case 'copy-room': {
              if (!roomLinkBox?.value) throw new Error('The room is still opening');
              const copied = await tryCopy(roomLinkBox.value);
              if (!copied) roomLinkBox.select();
              this.setNetLog(copied ? 'Invite link copied — send it to your friends.' : 'Select the link and copy it.');
              break;
            }
            case 'join-room':
              await joinRoom();
              break;
            case 'copy-offer':
              if (offer?.value) await tryCopy(offer.value);
              break;
            case 'accept':
              await this.emit('host-accept', answer?.value ?? '');
              if (answer) answer.value = '';
              this.setNetLog('Player connected.');
              break;
            case 'answer':
              await autoAnswer();
              break;
            case 'copy-answer':
              if (answer?.value) await tryCopy(answer.value);
              break;
            case 'leave':
              this.closeModal();
              this.emit('leave-net');
              break;
          }
        } catch (err) {
          showError(err);
        }
      };
    });
  }

  setNetLog(text: string, error = false): void {
    this.netLog = text;
    const el = this.modalHost.querySelector<HTMLElement>('#net-log');
    if (el) {
      el.textContent = text;
      el.style.color = error ? 'var(--red)' : '';
    }
    this.toast(text, error ? 'warn' : 'info');
  }

  setNetPeers(peers: string[]): void {
    this.netPeers = peers.length;
    const el = this.modalHost.querySelector('#net-peers');
    if (el) el.innerHTML = peers.map((p) => `<span class="peer-chip">${esc(p)}</span>`).join('') || '<span class="hint">No players connected yet</span>';
  }

  /** Open the Track Editor. `saved`: the map is already in the library, so
   * saving overwrites it and "Save as copy" keeps the original. */
  showEditor(map: MapDefinition | undefined, saved = false): void {
    this.closeModal();
    this.destroyEditor();
    this.menu?.remove();
    this.menu = null;
    this.hud.style.display = 'none';
    this.editor = new MapEditor(this.root, map, {
      onSave: (m) => { this.emit('save-map', m); this.closeEditorToMenu(); },
      onTest: (m) => { this.emit('test-map', m); this.destroyEditor(); this.hud.style.display = ''; },
      onExport: (m) => this.emit('export-map-object', m),
      onClose: () => this.closeEditorToMenu(),
    }, { saved });
  }

  private closeEditorToMenu(): void {
    this.destroyEditor();
    this.emit('open-menu');
  }

  private destroyEditor(): void {
    this.editor?.destroy();
    this.editor = null;
  }
}

/** The safety-car banner for the local driver: what the train wants of them.
 * Kept short: on a phone it shares a narrow slot between the controls. */
export function safetyBannerText(data: Pick<HUDData, 'safety' | 'scRole' | 'scPlace' | 'tyreTemp'>): string {
  if (data.safety.restart) {
    const cold = data.tyreTemp !== undefined && data.tyreTemp < 0.7 ? ' · cold tyres' : '';
    return data.scRole === 'restart' && data.scPlace === 1
      ? `SC in — you lead, green at the line${cold}`
      : `SC in this lap — hold position${cold}`;
  }
  switch (data.scRole) {
    case 'wave': return 'Waved by — pass the safety car';
    case 'train': return `Safety car · P${data.scPlace ?? 0} in queue · no overtaking`;
    default:
      return data.safety.hold ? 'Safety car — slow to delta' : 'Safety car — delta, close up';
  }
}
