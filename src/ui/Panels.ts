import { CAR_COLORS, formatTime } from '../core/types';
import {
  DEFAULT_KEYS, DEFAULT_KEYS_P2, RESERVED_KEYS, UI_SCALES, keyLabel, keysLabel,
  type GameSettings, type KeyAction, type KeyBindings,
} from '../core/Settings';
import { standings, type ChampionshipState } from '../game/Championship';
import type { GhostLap } from '../game/Ghost';
import type { Medal, MedalTimes } from '../game/Medals';
import { GHOST_TARGETS, type GhostTarget } from '../game/TimeTrial';
import { medalTargetsHtml } from './ProgressUi';
import { pursuitGapText } from '../game/Pursuit';
import type { PursuitHudData } from './PursuitHud';

/**
 * The newer screens — settings, tutorial, championship, time trial, the
 * replay bar and the second player's HUD — kept out of UI.ts so it stays
 * about the menu, the main HUD and the classic modals.
 */
export interface ModalApi {
  open(html: string): HTMLElement;
  close(): void;
  emit(action: string, payload?: any): any;
  toast(text: string, kind?: 'info' | 'good' | 'warn' | 'penalty'): void;
}

export function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

export function hex(n: number): string {
  return '#' + n.toString(16).padStart(6, '0');
}

const dot = (colorIndex: number) => `<span class="dot" style="display:inline-block;width:9px;height:9px;border-radius:3px;background:${hex(CAR_COLORS[colorIndex % CAR_COLORS.length])};margin-right:7px"></span>`;

/**
 * The capture-phase handler of a key-binding button that is currently
 * "armed". Only one may exist: re-arming or closing the dialog must take the
 * old one off `window`, otherwise a stale handler swallows the next key.
 */
let armedKeyHandler: ((e: KeyboardEvent) => void) | null = null;

function disarmKeyHandler(): void {
  if (!armedKeyHandler) return;
  window.removeEventListener('keydown', armedKeyHandler, true);
  armedKeyHandler = null;
}

// ---------- Settings ----------

const ACTION_NAMES: Record<KeyAction, string> = {
  throttle: 'Throttle', lane: 'Lane change / box', horn: 'Horn', boost: 'Push-to-pass (boost / DRS)',
};

/** Volumes, graphics quality and key bindings. Every change is emitted as
 * `settings` with the full new settings object, applied and saved at once. */
export function showSettings(api: ModalApi, current: GameSettings): void {
  const settings: GameSettings = JSON.parse(JSON.stringify(current));
  const commit = () => api.emit('settings', JSON.parse(JSON.stringify(settings)));
  const slider = (key: keyof GameSettings['sound'], label: string) => `
    <label class="setting-row slider-row"><span>${label}</span>
      <input type="range" min="0" max="100" step="5" value="${Math.round(settings.sound[key] * 100)}" data-volume="${key}" />
      <b data-volume-value="${key}">${Math.round(settings.sound[key] * 100)}%</b>
    </label>`;
  const keyRows = (player: 0 | 1) => {
    const keys = player === 0 ? settings.keys : settings.keys2;
    return (Object.keys(ACTION_NAMES) as KeyAction[]).map((a) => `
      <div class="setting-row"><span>${ACTION_NAMES[a]}</span>
        <button class="btn small key-bind" data-bind="${player}:${a}">${esc(keysLabel(keys[a]))}</button>
      </div>`).join('');
  };
  const render = () => {
    const modal = api.open(`
      <div class="modal-head"><h2>Settings</h2><button class="btn ghost small" data-modal="close">Close</button></div>
      <div class="settings-grid" data-key-capture>
        <div class="settings-col">
          <h3>Sound</h3>
          ${slider('master', 'Master')}
          ${slider('engine', 'Engine')}
          ${slider('effects', 'Effects')}
          ${slider('horn', 'Horns')}
          <h3>Graphics</h3>
          <label class="setting-row"><span>Quality</span>
            <select id="set-graphics">
              <option value="low" ${settings.graphics === 'low' ? 'selected' : ''}>Low — no shadows or antialiasing, light smoke</option>
              <option value="medium" ${settings.graphics === 'medium' ? 'selected' : ''}>Medium</option>
              <option value="high" ${settings.graphics === 'high' ? 'selected' : ''}>High</option>
            </select>
          </label>
          <p class="hint">Low is the one to pick on an older phone; it keeps the frame rate up with a full grid. Antialiasing follows the setting from the next launch. The game also trims detail by itself if frames run slow; press F3 to see what is in force.</p>
          <label class="setting-row"><span>Setting</span>
            <select id="set-scenery">
              <option value="landscape" ${settings.scenery === 'landscape' ? 'selected' : ''}>Countryside</option>
              <option value="room" ${settings.scenery === 'room' ? 'selected' : ''}>Living room — the set on the floor</option>
            </select>
          </label>
          <h3>Accessibility</h3>
          <label class="setting-row"><span>Motion</span>
            <select id="set-motion">
              <option value="auto" ${settings.reduceMotion === 'auto' ? 'selected' : ''}>Follow the system</option>
              <option value="on" ${settings.reduceMotion === 'on' ? 'selected' : ''}>Reduced — no animations, camera shake or speed lens</option>
              <option value="off" ${settings.reduceMotion === 'off' ? 'selected' : ''}>Full</option>
            </select>
          </label>
          <label class="setting-row"><span>Interface size</span>
            <select id="set-ui-scale">
              ${UI_SCALES.map((v) => `<option value="${v}" ${settings.uiScale === v ? 'selected' : ''}>${Math.round(v * 100)}%</option>`).join('')}
            </select>
          </label>
          <label class="setting-row"><span>Car markers</span>
            <select id="set-markers">
              <option value="0" ${!settings.contrastMarkers ? 'selected' : ''}>Standard</option>
              <option value="1" ${settings.contrastMarkers ? 'selected' : ''}>High contrast — numbered, not by colour alone</option>
            </select>
          </label>
          <label class="setting-row"><span>Reactions</span>
            <select id="set-reactions">
              <option value="0" ${!settings.hideReactions ? 'selected' : ''}>Show emoji reactions</option>
              <option value="1" ${settings.hideReactions ? 'selected' : ''}>Hide reactions</option>
            </select>
          </label>
          <h3>Controls</h3>
          <label class="setting-row"><span>Vibration</span>
            <select id="set-vibration">
              <option value="1" ${settings.vibration ? 'selected' : ''}>On — feel the grip run out</option>
              <option value="0" ${!settings.vibration ? 'selected' : ''}>Off</option>
            </select>
          </label>
          <label class="setting-row"><span>Desktop buttons</span>
            <select id="set-screen-controls">
              <option value="0" ${!settings.screenControls ? 'selected' : ''}>Hide the throttle lever and horn</option>
              <option value="1" ${settings.screenControls ? 'selected' : ''}>Show them on screen</option>
            </select>
          </label>
          <label class="setting-row"><span>Throttle</span>
            <select id="set-throttle">
              <option value="press" ${settings.throttleMode === 'press' ? 'selected' : ''}>Press — full power while held</option>
              <option value="slide" ${settings.throttleMode === 'slide' ? 'selected' : ''}>Slide — analog, by finger height</option>
            </select>
          </label>
          <p class="hint">Applies to the touch pedal and the on-screen lever. Keyboard and mouse are always full power; a gamepad trigger is always analog.</p>
        </div>
        <div class="settings-col">
          <h3>Keys</h3>
          ${keyRows(0)}
          <h3>Player 2 keys <small>(split screen)</small></h3>
          ${keyRows(1)}
          <p class="hint">Click a key, then press the new key (Esc cancels). C, V, R, Esc and +/− are reserved for the camera, READY, menu and zoom.</p>
          <div class="modal-actions"><button class="btn small" data-reset-keys>Reset keys</button></div>
        </div>
      </div>
      <div class="modal-actions"><button class="btn primary" data-modal="close">Done</button></div>`);
    modal.querySelectorAll<HTMLButtonElement>('[data-modal]').forEach((b) => { b.onclick = () => api.close(); });
    modal.querySelectorAll<HTMLInputElement>('[data-volume]').forEach((input) => {
      input.oninput = () => {
        const key = input.dataset.volume as keyof GameSettings['sound'];
        settings.sound[key] = Number(input.value) / 100;
        const out = modal.querySelector(`[data-volume-value="${key}"]`);
        if (out) out.textContent = `${input.value}%`;
        commit();
      };
    });
    const graphics = modal.querySelector<HTMLSelectElement>('#set-graphics')!;
    graphics.onchange = () => { settings.graphics = graphics.value as GameSettings['graphics']; commit(); };
    const motion = modal.querySelector<HTMLSelectElement>('#set-motion')!;
    motion.onchange = () => { settings.reduceMotion = motion.value as GameSettings['reduceMotion']; commit(); };
    const uiScale = modal.querySelector<HTMLSelectElement>('#set-ui-scale')!;
    uiScale.onchange = () => { settings.uiScale = Number(uiScale.value); commit(); };
    const markers = modal.querySelector<HTMLSelectElement>('#set-markers')!;
    markers.onchange = () => { settings.contrastMarkers = markers.value === '1'; commit(); };
    const reactions = modal.querySelector<HTMLSelectElement>('#set-reactions')!;
    reactions.onchange = () => { settings.hideReactions = reactions.value === '1'; commit(); };
    const scenery = modal.querySelector<HTMLSelectElement>('#set-scenery')!;
    scenery.onchange = () => { settings.scenery = scenery.value === 'room' ? 'room' : 'landscape'; commit(); };
    const vibration = modal.querySelector<HTMLSelectElement>('#set-vibration')!;
    vibration.onchange = () => { settings.vibration = vibration.value === '1'; commit(); };
    const screenControls = modal.querySelector<HTMLSelectElement>('#set-screen-controls')!;
    screenControls.onchange = () => { settings.screenControls = screenControls.value === '1'; commit(); };
    const throttle = modal.querySelector<HTMLSelectElement>('#set-throttle')!;
    throttle.onchange = () => { settings.throttleMode = throttle.value as GameSettings['throttleMode']; commit(); };
    modal.querySelector<HTMLButtonElement>('[data-reset-keys]')!.onclick = () => {
      settings.keys = JSON.parse(JSON.stringify(DEFAULT_KEYS));
      settings.keys2 = JSON.parse(JSON.stringify(DEFAULT_KEYS_P2));
      commit();
      render();
    };
    modal.querySelectorAll<HTMLButtonElement>('[data-bind]').forEach((btn) => {
      btn.onclick = () => {
        const [p, action] = btn.dataset.bind!.split(':') as [string, KeyAction];
        // Arming a second button (or reopening settings) first removes the
        // previous handler instead of stacking another capture listener.
        disarmKeyHandler();
        btn.textContent = 'Press a key…';
        btn.classList.add('armed');
        const onKey = (e: KeyboardEvent) => {
          // The dialog was closed while this button was armed: clean up
          // quietly instead of eating the player's next key.
          if (!btn.isConnected) {
            disarmKeyHandler();
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          disarmKeyHandler();
          const key = e.key.toLowerCase();
          if (key !== 'escape') {
            if (RESERVED_KEYS.includes(key)) {
              api.toast(`${keyLabel(key)} is reserved for the game`, 'warn');
            } else {
              const keys: KeyBindings = p === '0' ? settings.keys : settings.keys2;
              // A key drives one action per player: take it off the others.
              for (const other of Object.keys(keys) as KeyAction[]) {
                if (other !== action) keys[other] = keys[other].filter((k) => k !== key);
              }
              keys[action] = [key];
              commit();
            }
          }
          render();
        };
        armedKeyHandler = onKey;
        window.addEventListener('keydown', onKey, true);
      };
    });
  };
  render();
}

// ---------- Tutorial ----------

interface TutorialPage { title: string; body: string }

/** Touch layout is active (phones/tablets): explain the on-screen controls. */
function touchUi(): boolean {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('mobile-ui');
}

function tutorialPages(keys: KeyBindings): TutorialPage[] {
  const touch = touchUi();
  const k = (a: KeyAction) => `<b>${esc(keysLabel(keys[a]))}</b>`;
  const lane = touch ? 'the <b>LANE CHANGE</b> button' : k('lane');
  return [
    {
      title: 'Throttle — and only throttle',
      body: touch
        ? `<p>A slot car follows its slot: you never steer. Your one job is speed. Hold the big <b>THROTTLE</b> pedal at the bottom left for full power; let go to lift off. (Prefer analog power by finger height? Pick <b>Slide</b> under Settings.)</p>
        <p>Lift <b>before</b> a corner, not in it. Listen for the tyres: a <b>screech</b> means the car is sliding at its grip limit — that is the real cue. The amber “LIFT OFF” warning comes on early, as a reminder that a corner is coming.</p>
        <p>There is no brake — like a real slot car, lifting off shorts the motor and that is all the braking you get.</p>`
        : `<p>A slot car follows its slot: you never steer. Your one job is speed. Hold ${k('throttle')}, the left mouse button, the right trigger or the on-screen pedal. The trigger is analog and gives part throttle; the on-screen pedal is full power while held (or analog — Settings).</p>
        <p>Lift <b>before</b> a corner, not in it. Listen for the tyres: a <b>screech</b> means the car is sliding at its grip limit — that is the real cue. The amber “LIFT OFF” warning comes on early, as a reminder that a corner is coming.</p>
        <p>There is no brake — like a real slot car, lifting off shorts the motor and that is all the braking you get.</p>`,
    },
    {
      title: 'Deslots and the marshal',
      body: `<p>Carry too much speed through a corner and the car flies out of the slot. A marshal puts it back after a few seconds — the lost time is your penalty. Banked corners (like on the Speedway) hold you in at higher speed.</p>
        <p>With the safety car on, a big crash can bring it out: everyone queues behind it at reduced speed and nobody may overtake until it pits.</p>`,
    },
    {
      title: 'Lanes and overtaking',
      body: `<p>Cars in the same lane cannot pass each other. To overtake, hold ${touch ? lane : `${k('lane')} (or the right mouse button, the gamepad A/RB, or the LANE CHANGE button)`} <b>before</b> a lane-change point — where a slot branch crosses between the lanes. A single branch switches one way, a crossed pair switches both ways.</p>
        <p>Do not change lanes into a car that is right beside you: whoever swerves into the other car gets the time penalty, and a hard hit can deslot the car you hit.</p>`,
    },
    {
      title: 'Fuel and tyres wear out',
      body: `<p>Watch the <b>FUEL</b> and <b>TYRES</b> cards ${touch ? 'at the top left' : 'at the bottom right'}.</p>
        <ul>
          <li><b>Fuel</b> burns faster the harder you press the throttle. With an empty tank the motor only gives <b>30% throttle</b>, so the car crawls.</li>
          <li><b>Tyres</b> lose grip as they wear: worn tyres have up to <b>35% less grip</b>. Every corner has to be taken slower, and a speed that was safe on new tyres now deslots the car.</li>
          <li>Sliding wears tyres much faster than clean driving, so a screeching car is wasting rubber as well as time.</li>
          <li>A stronger magnet in your car setup gives more grip but wears the tyres faster.</li>
        </ul>
        <p>Short races (3–4 laps) are sprints with no stop needed. Longer races need a pit stop: the robots plan theirs too.</p>`,
    },
    {
      title: 'Pit stops',
      body: `<p>When a card turns red, a big <b>BOX, BOX!</b> warning appears. Hold ${lane} at the painted pit-entry line and the branch takes you into the box lane, from any lane. The box lane has a speed limit.</p>
        <p>The box lane has <b>two lines</b>. Let go, then press ${lane} again before the branch just after the entry to take the second line and skip a queue at the first box.</p>
        <p>While your car stands in its box a <b>pit-crew dial</b> appears: your car drives itself down the box lane, so stop the spinning pointer in the green with ${lane}, a left click or a tap on the dial. Green shortens the stop, the bright middle even more, a miss costs a little time.</p>
        <p>The stop takes longer the more fuel goes in and the more worn the tyres are, so stopping too early or too late both cost time. The car merges back onto the track by itself.</p>`,
    },
    {
      title: 'The start',
      body: `<p>Races start the Formula 1 way: five red lights come on one by one, then go out together after a random pause. <b>Go when they go out.</b> Moving before that is a jump start, and you are sent to the back of the grid.</p>
        <p>The <b>Race Weekend</b> chains practice, qualifying and the race: press READY${touch ? '' : ' (or <b>R</b>)'} when you are set. Your qualifying time decides your grid slot.</p>`,
    },
    {
      title: 'More ways to play',
      body: `<ul>
          <li><b>Time Trial</b> — no rivals, no fuel or tyre wear, just you against your best-lap ghost. You can export a ghost file and import a friend's.</li>
          <li><b>Championship</b> — pick a few circuits and race a season with F1 points.</li>
          <li><b>Multiplayer</b> — host a room and send friends the 6-letter code, or join a race to watch.</li>
          <li><b>Car setup</b> in the menu: the magnet trades grip against tyre wear and top speed, the gearing trades acceleration against top speed.</li>
        </ul>
        <p>${touch ? 'Tap the <b>VIEW</b> button to switch the camera; pinch to zoom, drag with two fingers to pan.' : 'Press <b>C</b> to switch the camera.'} You can open this guide again from the menu (How to play), and change keys and volumes under Settings.</p>`,
    },
  ];
}

/** A short paged guide. Shown on first launch and from the menu. */
export function showTutorial(api: ModalApi, keys: KeyBindings): void {
  const pages = tutorialPages(keys);
  let page = 0;
  const render = () => {
    const p = pages[page];
    const last = page === pages.length - 1;
    const modal = api.open(`
      <div class="modal-head"><h2>How to play · ${page + 1}/${pages.length}</h2><button class="btn ghost small" data-tutorial="skip">Skip</button></div>
      <div class="tutorial-dots">${pages.map((_, i) => `<span class="${i === page ? 'on' : ''}"></span>`).join('')}</div>
      <h3 class="tutorial-title">${esc(p.title)}</h3>
      <div class="tutorial-body">${p.body}</div>
      <div class="modal-actions">
        ${page > 0 ? '<button class="btn" data-tutorial="back">Back</button>' : ''}
        <button class="btn primary" data-tutorial="${last ? 'done' : 'next'}">${last ? "Let's race" : 'Next'}</button>
      </div>`);
    modal.querySelectorAll<HTMLButtonElement>('[data-tutorial]').forEach((b) => {
      b.onclick = () => {
        const a = b.dataset.tutorial;
        if (a === 'next') { page++; render(); } else if (a === 'back') { page--; render(); } else {
          api.close();
          api.emit('tutorial-done');
        }
      };
    });
  };
  render();
}

// ---------- Championship ----------

export function championshipTableHtml(state: ChampionshipState, highlight?: string): string {
  const rows = standings(state).map((d, i) => `
    <tr class="${d.key === highlight ? 'me' : ''}">
      <td>${i + 1}</td>
      <td>${dot(d.colorIndex)}${esc(d.name)}${d.robot ? ' <span class="hint">AI</span>' : ''}</td>
      <td><b>${d.points}</b></td>
      <td>${d.wins}</td>
      <td class="hint">${d.results.map((r) => (r === null ? '–' : `P${r}`)).join(' · ')}</td>
    </tr>`).join('');
  return `<table class="results-table">
      <thead><tr><th>#</th><th>Driver</th><th>Pts</th><th>Wins</th><th>Rounds</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" class="hint">No rounds raced yet</td></tr>'}</tbody>
    </table>`;
}

/** Create a championship, or see the table and start the next round. */
export function showChampionship(
  api: ModalApi,
  state: ChampionshipState | null,
  maps: { id: string; name: string }[],
  canRun: boolean,
): void {
  const nameOf = (id: string) => maps.find((m) => m.id === id)?.name ?? 'Missing circuit';
  if (state) {
    const done = state.round >= state.rounds.length;
    const calendar = state.rounds.map((id, i) => `<span class="lap-chip ${i === state.round ? 'active' : ''}">R${i + 1} ${esc(nameOf(id))}${i < state.round ? ' ✓' : ''}</span>`).join('');
    const modal = api.open(`
      <div class="modal-head"><h2>${esc(state.name)}</h2><button class="btn ghost small" data-modal="close">Close</button></div>
      <div class="lap-chips">${calendar}</div>
      <p class="hint">${done ? 'The season is over.' : `Next: round ${state.round + 1} of ${state.rounds.length} — ${esc(nameOf(state.rounds[state.round]))} (${state.roundFormat === 'weekend' ? 'full weekend' : 'race'}${state.pursuit ? ', pursuit' : ''})`}. Points 25-18-15-12-10-8-6-4-2-1, plus 1 for the fastest lap.</p>
      ${championshipTableHtml(state)}
      <div class="modal-actions">
        ${!done && canRun ? '<button class="btn primary" data-champ="start">Start next round</button>' : ''}
        <button class="btn danger" data-champ="abandon">${done ? 'Clear season' : 'Abandon season'}</button>
      </div>`);
    modal.querySelectorAll<HTMLButtonElement>('[data-modal]').forEach((b) => { b.onclick = () => api.close(); });
    modal.querySelectorAll<HTMLButtonElement>('[data-champ]').forEach((b) => {
      b.onclick = () => {
        if (b.dataset.champ === 'abandon' && !done && !window.confirm('Abandon this championship?')) return;
        api.emit(b.dataset.champ === 'start' ? 'champ-start' : 'champ-abandon');
      };
    });
    return;
  }
  const options = maps.map((m, i) => `
    <label class="champ-pick"><input type="checkbox" value="${esc(m.id)}" ${i < 4 ? 'checked' : ''} /> ${esc(m.name)}</label>`).join('');
  const modal = api.open(`
    <div class="modal-head"><h2>New championship</h2><button class="btn ghost small" data-modal="close">Close</button></div>
    <label class="setting-row"><span>Name</span><input id="champ-name" maxlength="40" value="Slot Car Cup" /></label>
    <label class="setting-row"><span>Each round</span>
      <select id="champ-format">
        <option value="race">A single race</option>
        <option value="weekend">Practice → qualifying → race</option>
      </select>
    </label>
    <label class="setting-row"><span>Race type</span>
      <select id="champ-pursuit">
        <option value="">Normal races (mode from the menu)</option>
        <option value="pursuit">Pursuit races</option>
      </select>
    </label>
    <p class="hint">Pick the circuits, raced in this order. The race length and AI field from the menu apply to every round. Robots and humans score the same F1 points. Pursuit races only score in a championship set to pursuit.</p>
    <div class="champ-grid">${options}</div>
    <div class="modal-actions"><button class="btn primary" data-champ="create" ${canRun ? '' : 'disabled'}>Start the season</button></div>`);
  modal.querySelectorAll<HTMLButtonElement>('[data-modal]').forEach((b) => { b.onclick = () => api.close(); });
  modal.querySelector<HTMLButtonElement>('[data-champ="create"]')!.onclick = () => {
    const rounds = [...modal.querySelectorAll<HTMLInputElement>('.champ-pick input:checked')].map((i) => i.value);
    if (!rounds.length) { api.toast('Pick at least one circuit', 'warn'); return; }
    api.emit('champ-create', {
      name: (modal.querySelector('#champ-name') as HTMLInputElement).value.trim() || 'Championship',
      rounds,
      format: (modal.querySelector('#champ-format') as HTMLSelectElement).value,
      pursuit: (modal.querySelector('#champ-pursuit') as HTMLSelectElement).value === 'pursuit',
    });
  };
}

// ---------- Time trial ----------

export function showTimeTrial(
  api: ModalApi,
  info: {
    mapName: string; best: GhostLap | null; rival: GhostLap | null;
    /** Medal targets (null while they are being worked out), the best medal
     * held, and which ghost the delta races against. */
    medals?: { times: MedalTimes | null; held: Medal | null; heldLap: number | null; pending: boolean };
    target?: GhostTarget;
  },
): void {
  const ghostLine = (g: GhostLap | null, empty: string) => g
    ? `<b>${formatTime(g.lapTime)}</b> by ${esc(g.driver)}${g.date ? ` <span class="hint">· ${new Date(g.date).toLocaleDateString()}</span>` : ''}`
    : `<span class="hint">${empty}</span>`;
  const modal = api.open(`
    <div class="modal-head"><h2>Time Trial · ${esc(info.mapName)}</h2><button class="btn ghost small" data-modal="close">Close</button></div>
    <p class="hint">Just you and the clock: no rivals, no fuel or tyre wear. Your best lap is saved as a ghost car you race against next time; the live delta shows whether you are ahead (green) or behind (red).</p>
    <div class="setting-row"><span>Your best ghost</span><span>${ghostLine(info.best, 'No lap yet')}</span></div>
    <div class="setting-row"><span>Rival ghost</span><span>${ghostLine(info.rival, 'None — import a friend\'s ghost file')}</span></div>
    ${info.medals ? `<h3 class="tt-sub">Medals</h3><div id="tt-medals">${medalTargetsHtml(info.medals.times, info.medals.held, info.medals.pending, info.medals.heldLap)}</div>` : ''}
    ${info.target ? `<div class="setting-row"><span>Race against</span><span class="tt-target" role="group" aria-label="Ghost to race against">${GHOST_TARGETS.map((t) => {
      const available = t.id === 'best' ? !!info.best : t.id === 'rival' ? !!info.rival : !!info.medals?.times;
      return `<button class="btn small ${info.target === t.id ? 'on' : ''}" data-tt-target="${t.id}" aria-pressed="${info.target === t.id}" ${available ? '' : 'disabled'}>${esc(t.label)}</button>`;
    }).join('')}</span></div>` : ''}
    <div class="modal-actions">
      <button class="btn primary" data-tt="start">Start time trial</button>
      ${info.best ? '<button class="btn" data-tt="export">Export my ghost</button>' : ''}
      <label class="btn">Import rival ghost<input type="file" accept=".json,application/json" hidden id="tt-file" /></label>
      ${info.rival ? '<button class="btn danger" data-tt="clear-rival">Remove rival</button>' : ''}
    </div>`);
  modal.querySelectorAll<HTMLButtonElement>('[data-modal]').forEach((b) => { b.onclick = () => api.close(); });
  modal.querySelectorAll<HTMLButtonElement>('[data-tt]').forEach((b) => {
    b.onclick = () => api.emit(`tt-${b.dataset.tt}`);
  });
  modal.querySelectorAll<HTMLButtonElement>('[data-tt-target]').forEach((b) => {
    b.onclick = () => {
      api.emit('tt-target', b.dataset.ttTarget);
      modal.querySelectorAll<HTMLButtonElement>('[data-tt-target]').forEach((o) => {
        o.classList.toggle('on', o === b);
        o.setAttribute('aria-pressed', String(o === b));
      });
    };
  });
  const file = modal.querySelector<HTMLInputElement>('#tt-file')!;
  file.onchange = () => { if (file.files?.[0]) api.emit('tt-import', file.files[0]); };
}

/** Refresh the medal targets of an open time-trial panel (they may only
 * become known after the reference lap has been simulated). */
export function refreshTimeTrialMedals(medals: { times: MedalTimes | null; held: Medal | null; heldLap: number | null; pending: boolean }): void {
  const el = typeof document === 'undefined' ? null : document.getElementById('tt-medals');
  if (!el) return;
  el.innerHTML = medalTargetsHtml(medals.times, medals.held, medals.pending, medals.heldLap);
  const medalBtn = document.querySelector<HTMLButtonElement>('[data-tt-target="medal"]');
  if (medalBtn) medalBtn.disabled = !medals.times;
}

// ---------- Replay bar ----------

/** Transport controls for the instant replay. */
export class ReplayBar {
  private el: HTMLElement;

  constructor(root: HTMLElement, emit: (action: string, payload?: any) => any) {
    this.el = document.createElement('div');
    this.el.className = 'replay-bar';
    this.el.style.display = 'none';
    this.el.innerHTML = `
      <span class="replay-tag" id="replay-label">REPLAY</span>
      <button class="btn small" data-replay="restart" title="From the start">⏮</button>
      <button class="btn small" data-replay="pause" id="replay-pause">⏸</button>
      <input type="range" id="replay-seek" min="0" max="1000" value="0" />
      <span class="replay-time" id="replay-time">0.0 s</span>
      <button class="btn small" data-replay="speed" id="replay-speed">1×</button>
      <button class="btn small" data-replay="camera">View</button>
      <button class="btn small primary" data-replay="exit">Close replay</button>`;
    root.appendChild(this.el);
    this.el.querySelectorAll<HTMLButtonElement>('[data-replay]').forEach((b) => {
      b.onclick = () => emit(`replay-${b.dataset.replay}`);
    });
    const seek = this.el.querySelector<HTMLInputElement>('#replay-seek')!;
    seek.oninput = () => emit('replay-seek', Number(seek.value) / 1000);
  }

  show(label: string): void {
    this.el.style.display = '';
    this.el.querySelector('#replay-label')!.textContent = label;
  }

  hide(): void {
    this.el.style.display = 'none';
  }

  update(time: number, start: number, end: number, paused: boolean, speed: number): void {
    const span = Math.max(0.001, end - start);
    const seek = this.el.querySelector<HTMLInputElement>('#replay-seek')!;
    if (document.activeElement !== seek) seek.value = String(Math.round(((time - start) / span) * 1000));
    this.el.querySelector('#replay-time')!.textContent = `${(time - start).toFixed(1)} / ${span.toFixed(1)} s`;
    this.el.querySelector('#replay-pause')!.textContent = paused ? '▶' : '⏸';
    this.el.querySelector('#replay-speed')!.textContent = speed === 1 ? '1×' : `${speed}×`;
  }
}

// ---------- Split screen: player 2 HUD ----------

export interface PlayerHudData {
  name: string;
  speed: number;
  lap: number;
  totalLaps: number;
  position: number;
  carCount: number;
  bestLap: number;
  fuel: number;
  wear: number;
  deslotted: boolean;
  pitRequest: boolean;
  inPit: boolean;
  /** Joker race: the joker still owed ('todo') or served; null otherwise. */
  joker?: 'todo' | 'done' | null;
  /** Pursuit race: target, chaser and elimination; null otherwise. */
  pursuit?: PursuitHudData | null;
  cameraLabel: string;
}

/** A compact HUD for player 2 in the bottom half of a split screen. */
export class PlayerTwoHud {
  private el: HTMLElement;

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'p2-hud';
    this.el.style.display = 'none';
    root.appendChild(this.el);
  }

  hide(): void {
    this.el.style.display = 'none';
  }

  update(d: PlayerHudData): void {
    this.el.style.display = '';
    const fuel = Math.round(Math.max(0, d.fuel) * 100);
    const tyres = Math.round(Math.max(0, 1 - d.wear) * 100);
    const color = (v: number, warn: number, bad: number) => (v < bad ? 'var(--red)' : v < warn ? 'var(--amber)' : 'var(--green)');
    const status = d.deslotted ? 'DESLOTTED'
      : d.joker === 'todo' && d.pitRequest && !d.inPit ? '1 PIT TO GO — CALLED IN'
        : d.pitRequest ? 'BOX THIS LAP' : d.inPit ? 'BOX LANE'
          : !d.joker && !d.pursuit && (fuel < 22 || tyres < 35) ? 'BOX, BOX!' : '';
    const p = d.pursuit;
    const lapText = p ? `Lap ${Math.min(Math.max(1, p.lap), p.lapLimit)}/${p.lapLimit}` : `Lap ${d.lap}/${d.totalLaps || '—'}`;
    this.el.innerHTML = `
      <div class="p2-name">P2 · ${esc(d.name)} <span class="hint">${esc(d.cameraLabel)} (V)</span></div>
      <div class="p2-speed">${Math.round(d.speed * 3.6)}<small> km/h</small></div>
      <div class="p2-row">P${d.position}/${d.carCount} · ${lapText} · Best ${formatTime(d.bestLap)}</div>
      ${p
        ? p.out
          ? `<div class="p2-row"><span class="out-tag">OUT</span> ${p.out.by ? `caught by ${esc(p.out.by)}` : 'retired'}</div>`
          : p.winner
            ? `<div class="p2-row"><b style="color:var(--green)">${p.winner.you ? 'You win the pursuit!' : `${esc(p.winner.name)} wins`}</b></div>`
            : `${p.target ? `<div class="p2-row">Chasing ${esc(p.target.name)} <b style="color:var(--green)">${pursuitGapText(p.target.gap, p.target.time)}</b></div>` : ''}
               ${p.chaser ? `<div class="p2-row">Chased by ${esc(p.chaser.name)} <b style="color:var(--amber)">${pursuitGapText(p.chaser.gap, p.chaser.time)}</b></div>` : ''}`
        : d.joker
        ? `<div class="p2-row">Joker lap <b style="color:${d.joker === 'done' ? 'var(--green)' : 'var(--amber)'}">${d.joker === 'done' ? 'PIT DONE' : '1 PIT TO GO'}</b></div>`
        : `<div class="p2-row">Fuel <b style="color:${color(fuel, 45, 22)}">${fuel}%</b> · Tyres <b style="color:${color(tyres, 65, 35)}">${tyres}%</b></div>`}
      ${status ? `<div class="p2-status">${status}</div>` : ''}`;
  }
}
