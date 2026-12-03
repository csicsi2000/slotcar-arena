import { BUILTIN_MAPS } from '../track/builtinMaps';
import { MapStore } from '../track/MapStore';
import { TrackModel } from '../track/TrackModel';
import { readMapFile, downloadMap } from '../track/MapFormat';
import { decodeTrackPayload, encodeTrackLink, trackPayloadFromLocation } from '../track/ShareLink';
import { RaceManager } from '../game/RaceManager';
import {
  emptyInput, CAR_COLORS, DEFAULT_SETUP, RACE_LENGTH_OPTIONS, sanitizeSetup, type CarSetup,
  type CameraMode, type CarInput, type CarVisual, type Difficulty, type MapDefinition, type RaceSnapshot,
} from './types';
import { PHYSICS } from '../physics/CarPhysics';
import { GameRenderer } from '../render/GameRenderer';
import { codeToLink, inviteCodeFromLocation, P2P, roomCodeFromLocation, type NetMessage } from '../net/P2P';
import { roomLink } from '../net/signalling';
import { SnapshotBuffer } from '../net/SnapshotBuffer';
import { OwnCarPredictor } from '../net/OwnCarPredictor';
import { UI, type MenuData, type ResultsExtra } from '../ui/UI';
import {
  championshipTableHtml, showChampionship, showSettings, showTimeTrial, showTutorial,
} from '../ui/Panels';
import { AIDriver } from '../game/AIDriver';
import { PitQte, QTE_NONE } from '../game/PitQte';
import { hornLevel, SoundManager } from '../audio/SoundManager';
import { cleanName, loadProfile, sanitizeProfile, saveProfile, type PlayerProfile } from './Profile';
import { InputController } from './Input';
import { keysLabel, loadSettings, sanitizeSettings, saveSettings, type GameSettings } from './Settings';
import {
  createChampionship, currentRoundMap, driverKey, isFinished, loadChampionship, recordRound,
  saveChampionship, type ChampionshipState,
} from '../game/Championship';
import { downloadGhost, readGhostFile, saveRivalGhost } from '../game/Ghost';
import { TimeTrial } from '../game/TimeTrial';
import { photoFinish, ReplayPlayer, ReplayRecorder } from '../game/Replay';
import { canInstall, INSTALLABLE_EVENT, promptInstall } from '../pwa';
import {
  BroadcastDirector, BroadcastFeed, RaceTiming, type BroadcastMoment, type BroadcastShot,
} from '../game/Broadcast';

/** Party mode: at most one highlight replay this often (session seconds). */
const HIGHLIGHT_GAP = 25;

const AI_BASE = 100;
/** Player 2's car in split screen. */
const P2_ID = 50;
/** Car id of a guest who joined only to watch. */
const SPECTATOR_ID = -1;
/** How long a dropped guest's car is kept for them to reconnect to. */
const RECONNECT_GRACE_MS = 120_000;

type Role = 'solo' | 'host' | 'guest';
type Mode = 'race' | 'timetrial';

/** Top-level controller: input, simulation authority, networking and UI. */
export class Game {
  private renderer: GameRenderer;
  private ui: UI;
  private store = new MapStore();
  private settings: GameSettings = loadSettings();
  private input: InputController;

  private map: MapDefinition = BUILTIN_MAPS[0];
  private track: TrackModel;
  private race: RaceManager | null = null;
  private p2p: P2P | null = null;
  private role: Role = 'solo';
  private mode: Mode = 'race';
  /** Two local drivers share the screen (solo only). */
  private split = false;
  /** Name, paint, body and setup, remembered in local storage between visits. */
  private profile: PlayerProfile = loadProfile();
  private localId = 0;
  private snapshot: RaceSnapshot | null = null;
  /** Guest-side buffer: turns the host's periodic snapshots into smooth motion. */
  private netBuffer = new SnapshotBuffer();
  /** Guest-side prediction of the local car: same physics, live input,
   * eased toward the host's authoritative snapshots every arrival. */
  private predictor = new OwnCarPredictor();
  private cameraModes: CameraMode[] = ['follow', 'follow'];
  /** The map being test-driven from the editor, if any — gives the HUD its
   * "back to the editor" button so a test lap is never a one-way trip. */
  private testMap: MapDefinition | null = null;
  /** A session was started on the loaded circuit: the menu offers "Resume".
   * Touch players have no Esc key, so without it the menu is a dead end. */
  private sessionLive = false;

  private menuOpen = true;
  private resultShown = false;
  private lastFrame = 0;
  private lastBroadcast = 0;
  private lastInputSend = 0;
  private lastPing = 0;
  private seq = 0;
  private nextCarId = 1;

  private peerCars = new Map<number, number>();
  /** Each connected guest's racer profile (name, paint, body), by peer id. */
  private peerProfiles = new Map<number, PlayerProfile>();
  /** Guests who joined to watch, by peer id (name). */
  private spectators = new Map<number, string>();
  /** Reconnect tokens: the token of each connected guest, by peer id … */
  private peerTokens = new Map<number, string>();
  /** … and the car a dropped guest may reclaim, by token. */
  private parkedCars = new Map<string, { carId: number; until: number }>();
  /** Host: round-trip time to each remote car's driver. */
  private pings = new Map<number, number>();
  /** Host: guests (peer ids) voting for a rematch on the results screen. */
  private rematchVotes = new Set<number>();
  /** Online lobby: car ids of guests who pressed READY in the menu (the host
   * owns it; guests mirror it from the host's `lobby` messages). */
  private lobbyReady = new Set<number>();
  /** Host: the last start the lobby held back — pressing it again soon after starts anyway. */
  private lobbyBlocked = { action: '', at: 0 };
  private rematchTimer: number | undefined;
  /** The host's racer name, learned from the welcome message on guests. */
  private hostName = '';
  /** Guest: the host's magnet and gearing, which every car in the room runs. */
  private hostSetup: CarSetup | null = null;
  /** Online: every car runs the host's magnet and gearing (host's choice; a
   * guest learns it from the host's `setup` message). */
  private sharedSetup = localStorage.getItem('slotcar.sharedSetup') !== 'off';
  /** Guests: the welcome message has assigned our car id. Until then
   * localId is a meaningless 0 and nothing may be predicted or replaced. */
  private carIdAssigned = false;
  /** Guest: join (or joined) only to watch. */
  private spectatorJoin = false;
  private spectator = false;
  /** Guest: reconnecting after the host link dropped. */
  private reconnecting = false;
  private remoteInputs = new Map<number, CarInput>();
  /** Pit-crew quick-time events of the local drivers (player 1, player 2). */
  private pitQtes = [new PitQte(), new PitQte()];
  private qteLaneWasHeld = [false, false];
  /** Host/solo: a local grade waiting for the next simulation step. */
  private pendingQte = [QTE_NONE, QTE_NONE];
  /** Guest: the latest grade, resent with every input until the host has
   * surely seen it; the host dedupes by sequence number. */
  private qteSeq = Math.floor(Math.random() * 1e9);
  private qteGrade = QTE_NONE;
  /** Host: last quick-time sequence number applied per remote car. */
  private qteSeen = new Map<number, number>();
  private aiDrivers = new Map<number, AIDriver>();
  private aiCount = 2;
  private safetyCarEnabled = localStorage.getItem('slotcar.safetycar') === 'on';
  private difficulty: Difficulty = 'medium';
  private sound = new SoundManager();
  private lastCountdownBeep = -1;
  /** Last F1 start light that has beeped, so each pod chimes once. */
  private lastLightsBeep = 0;
  private lastEventId = 0;
  private wasSafetyActive = false;

  private championship: ChampionshipState | null = loadChampionship();
  /** The race now running is a championship round, to be scored when it ends. */
  private championshipLive = false;
  /** The round just scored, for the results screen. */
  private championshipScored = false;
  private timeTrial = new TimeTrial();
  private replayRecorder = new ReplayRecorder();
  private replayClock = 0;
  private replay: ReplayPlayer | null = null;
  private replayFocus = 0;

  /** Party mode: this host runs the room on a big screen without a car. */
  private party = false;
  /** Party: the open room, or why it could not be opened. */
  private partyRoom: { code: string; link: string } | null = null;
  private partyError: string | null = null;
  /** Guest: the host is a party screen, not a rival driver. */
  private hostParty = false;
  /** Party broadcast: live gaps, the moments feed and the auto-director. */
  private timing = new RaceTiming();
  private feed = new BroadcastFeed();
  private director = new BroadcastDirector();
  /** Bumped on every camera cut the renderer must make (director cuts, replays). */
  private bcCut = 0;
  private lastDirectorCut = -1;
  /** A highlight replay on the big screen, and the one waiting to roll. */
  private bcReplay: { player: ReplayPlayer; focus: number; other: number | null; label: string } | null = null;
  private bcPending: { focus: number; other: number | null; label: string; at: number; fireAt: number } | null = null;
  private lastHighlight = -Infinity;

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.renderer = new GameRenderer(canvas);
    this.ui = new UI(uiRoot, (action, payload) => this.handleAction(action, payload));
    this.input = new InputController({
      canvas,
      screen: () => ({ throttle: this.ui.throttleValue, lane: this.ui.laneChangeHeld, horn: this.ui.hornHeld }),
      blocked: () => this.menuOpen || this.ui.hasOverlay || this.ui.editorOpen || !!this.replay,
      unlockAudio: () => this.sound.unlock(),
      zoomBy: (d) => this.renderer.camera.zoomBy(d),
      zoomByScale: (s) => this.renderer.camera.zoomByScale(s),
      panBy: (dx, dy) => this.renderer.camera.panBy(dx, dy),
      action: (name, player) => {
        if (name === 'camera') this.toggleCamera(player);
        else if (name === 'menu') this.toggleMenu();
        else if (name === 'ready') this.handleAction('ready');
        else if (name === 'zoom-in') this.renderer.camera.zoomByScale(1.25);
        else this.renderer.camera.zoomByScale(0.8);
      },
    }, () => this.settings);
    this.track = new TrackModel(this.map);
    this.renderer.loadTrack(this.track);
    this.ui.broadcast.setTrack(this.track);
    this.applySettings();
    this.createAuthority();
    window.addEventListener('resize', () => this.renderer.resize());
    // Closing the tab tears the data channels down cleanly, so the others
    // see the driver leave at once instead of after a long ICE timeout,
    // and a host's room code is released on the PeerJS server.
    window.addEventListener('pagehide', () => this.p2p?.close());
    window.addEventListener(INSTALLABLE_EVENT, () => this.refreshMenu());
    this.ui.showMenu(this.menuData());
    // Opening a shared link joins the race by itself: a `#room=` link
    // connects straight through the PeerJS room; a manual `#sca=` invite
    // opens the guest panel with the reply generated automatically; a
    // `#track=` link adds the circuit to the library and selects it.
    const linkedRoom = roomCodeFromLocation();
    const linkedInvite = linkedRoom ? null : inviteCodeFromLocation();
    const linkedTrack = trackPayloadFromLocation();
    if (linkedRoom) void this.joinRoomFromLink(linkedRoom);
    else if (linkedInvite) this.setupNetwork('guest', { invite: linkedInvite });
    else if (linkedTrack) void this.openTrackLink(linkedTrack);
    else if (!this.settings.tutorialDone) showTutorial(this.ui.modalApi, this.settings.keys);
    if (import.meta.env.DEV) (window as any).__game = this;
    requestAnimationFrame(this.frame);
  }

  // ---------- Setup ----------

  private applySettings(): void {
    this.sound.setLevels(this.settings.sound);
    this.renderer.setQuality(this.settings.graphics);
    this.ui.setThrottleMode(this.settings.throttleMode);
    this.applyRaceLength();
  }

  private applyRaceLength(): void {
    const length = RACE_LENGTH_OPTIONS.find((o) => o.id === this.settings.raceLength) ?? RACE_LENGTH_OPTIONS[2];
    if (this.race) {
      this.race.raceLength = { ...length.length };
      this.race.jokerMode = this.settings.raceMode === 'joker';
    }
  }

  private createAuthority(): void {
    this.race = new RaceManager(this.track);
    this.race.setSafetyCarEnabled(this.safetyCarEnabled);
    this.race.timeTrial = this.mode === 'timetrial';
    this.applyRaceLength();
    // Each robot reacts to lights out at its own difficulty's pace.
    this.race.robotReaction = (id) => this.aiDrivers.get(id)?.launchDelay();
    // A party host watches from the big screen: it has no car of its own.
    if (!this.party) {
      this.race.addCar(0, this.profile.name, this.profile.colorIndex, false, this.profile.design, this.profile.setup);
    }
    if (this.split && this.role === 'solo' && this.mode === 'race') {
      this.race.addCar(P2_ID, 'Player 2', (this.profile.colorIndex + 3) % CAR_COLORS.length, false, undefined, DEFAULT_SETUP);
    }
    for (const [peerId, carId] of this.peerCars) {
      const peer = this.peerProfiles.get(peerId);
      this.race.addCar(
        carId, peer?.name ?? `Player ${carId}`, peer?.colorIndex ?? carId % CAR_COLORS.length,
        false, peer?.design, this.peerSetup(peerId),
      );
    }
    this.nextCarId = Math.max(0, ...this.peerCars.values(), ...[...this.parkedCars.values()].map((p) => p.carId)) + 1;

    this.aiDrivers.clear();
    if (this.role !== 'guest' && this.mode === 'race') {
      for (let i = 0; i < this.aiCount; i++) {
        const id = AI_BASE + i;
        this.race.addCar(id, `AI ${i + 1}`, id % CAR_COLORS.length, true);
        this.aiDrivers.set(id, new AIDriver(id, this.difficulty));
      }
    }
  }

  private loadMap(map: MapDefinition): void {
    this.map = map;
    this.track = new TrackModel(map);
    this.renderer.loadTrack(this.track);
    this.ui.broadcast.setTrack(this.track);
    this.sessionLive = false;
    if (this.role === 'guest') {
      this.race = null;
    } else {
      this.createAuthority();
    }
    this.snapshot = null;
    this.netBuffer.clear();
    this.predictor.clear();
    this.resultShown = false;
    this.timeTrial.load(map.id, map.name);
    this.replayRecorder.clear();
    if (this.role !== 'guest' && this.p2p) this.p2p.send(null, { type: 'map', map });
  }

  /** Switch between racing and time trial; rebuilds the grid when it changes. */
  private setMode(mode: Mode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (this.role !== 'guest') this.loadMap(this.map);
  }

  private peerNameList(): string[] {
    return [
      ...[...this.peerProfiles.values()].map((p) => p.name),
      ...[...this.spectators.values()].map((n) => `${n} (watching)`),
    ];
  }

  private menuData(): MenuData {
    return {
      maps: BUILTIN_MAPS,
      customMaps: this.store.list(),
      activeMapId: this.map.id,
      playerName: this.profile.name,
      colorIndex: this.profile.colorIndex,
      design: this.profile.design,
      setup: this.role === 'guest' && this.sharedSetup ? (this.hostSetup ?? DEFAULT_SETUP) : this.profile.setup,
      setupLocked: this.role === 'guest' && this.sharedSetup,
      sharedSetup: this.sharedSetup,
      activeMap: this.map,
      role: this.role,
      netStatus: this.role === 'host' ? 'Hosting' : this.role === 'guest' ? (this.spectator ? 'Watching' : 'Connected') : 'Offline',
      players: this.playersInfo(),
      isMultiplayer: this.role !== 'solo',
      aiCount: this.aiCount,
      difficulty: this.difficulty,
      soundEnabled: this.sound.enabled,
      safetyCarEnabled: this.safetyCarEnabled,
      testingCustom: !!this.testMap,
      raceLength: this.settings.raceLength,
      raceMode: this.settings.raceMode,
      splitScreen: this.split,
      canInstall: canInstall(),
      canSaveTrack: this.role === 'guest' && !this.map.id.startsWith('builtin_') && !this.store.get(this.map.id),
      championship: this.championship
        ? { name: this.championship.name, round: this.championship.round, rounds: this.championship.rounds.length }
        : null,
      lobby: this.lobbyInfo(),
      canResume: this.party
        ? this.hasDrivableSession()
        : this.role !== 'guest' && this.sessionLive && !!this.race
          && this.race.session.phase !== 'finished' && this.race.session.phase !== 'idle',
      party: this.party
        ? {
          code: this.partyRoom?.code ?? null,
          link: this.partyRoom?.link ?? null,
          error: this.partyError,
          localOnly: /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname),
          spectators: [...this.spectators.values()],
        }
        : null,
    };
  }

  /** The magnet and gearing every car runs when the setup is shared: the
   * host's own — or, for a party host without a car, the balanced default. */
  private roomSetup(): CarSetup {
    return this.party ? { ...DEFAULT_SETUP } : this.profile.setup;
  }

  /** Human drivers for the menu's session players panel. */
  private playersInfo(): MenuData['players'] {
    const players: MenuData['players'] = [{
      name: this.profile.name, carId: this.localId, colorIndex: this.profile.colorIndex,
      isLocal: true, isHost: this.role === 'host',
      ready: this.role === 'guest' && !this.spectator ? this.lobbyReady.has(this.localId) : undefined,
    }];
    if (this.split && this.role === 'solo') {
      players.push({ name: 'Player 2', carId: P2_ID, colorIndex: (this.profile.colorIndex + 3) % CAR_COLORS.length, isLocal: true, isHost: false });
    }
    if (this.role === 'guest') {
      // The guest knows the host by name; the rest of the grid arrives via
      // snapshots, which also carry everyone's paint.
      // A party host is the big screen, not a driver on the grid.
      const host = this.snapshot?.cars.find((c) => c.id === 0);
      if (!this.hostParty) {
        players.push({
          name: this.hostName || 'Host', carId: 0, colorIndex: host?.colorIndex ?? 0,
          isLocal: false, isHost: true,
        });
      }
      for (const car of this.snapshot?.cars ?? []) {
        if (car.id === 0 || car.id === this.localId || car.id >= AI_BASE) continue;
        players.push({
          name: car.name, carId: car.id, colorIndex: car.colorIndex, isLocal: false, isHost: false,
          ready: this.lobbyReady.has(car.id),
        });
      }
    } else {
      for (const [peerId, carId] of this.peerCars) {
        const peer = this.peerProfiles.get(peerId);
        players.push({
          name: peer?.name ?? `Player ${carId}`, carId,
          colorIndex: peer?.colorIndex ?? carId % CAR_COLORS.length, isLocal: false, isHost: false,
          ready: this.lobbyReady.has(carId),
        });
      }
    }
    return players;
  }

  /** Online lobby state for the menu: null offline or for a spectator. */
  private lobbyInfo(): MenuData['lobby'] {
    if (this.role === 'solo' || this.spectator) return null;
    const guests = this.role === 'host'
      ? [...this.peerCars.values()]
      : (this.snapshot?.cars ?? []).map((c) => c.id).filter((id) => id !== 0 && id < AI_BASE);
    if (this.role === 'guest' && !guests.includes(this.localId) && this.carIdAssigned) guests.push(this.localId);
    return {
      youReady: this.role === 'guest' && this.lobbyReady.has(this.localId),
      readyCount: guests.filter((id) => this.lobbyReady.has(id)).length,
      guests: guests.length,
    };
  }

  /** Host: tell every guest who is READY in the lobby. */
  private broadcastLobby(nudge = false): void {
    if (this.role !== 'host') return;
    this.p2p?.send(null, { type: 'lobby', ready: [...this.lobbyReady], nudge });
  }

  /** Host: a session start waits until every guest has pressed READY in the
   * menu. Pressing the same start again within a few seconds overrides the
   * wait, so a guest who walked away cannot hold the room forever. */
  private lobbyAllows(action: string): boolean {
    if (this.role !== 'host') return true;
    if (this.party && this.peerCars.size === 0 && this.aiCount === 0) {
      this.ui.toast('Nobody on the grid yet: scan the QR code to join, or add AI drivers', 'warn');
      return false;
    }
    const waiting = [...this.peerCars].filter(([, carId]) => !this.lobbyReady.has(carId));
    if (waiting.length === 0) return true;
    const now = performance.now();
    if (this.lobbyBlocked.action === action && now - this.lobbyBlocked.at < 6000) return true;
    this.lobbyBlocked = { action, at: now };
    const names = waiting.map(([peerId, carId]) => this.peerProfiles.get(peerId)?.name ?? `Player ${carId + 1}`);
    this.ui.toast(`Waiting for ${names.join(', ')} to press READY — press again to start anyway`, 'warn');
    this.broadcastLobby(true);
    return false;
  }

  private refreshMenu(): void {
    if (this.menuOpen) this.ui.showMenu(this.menuData());
  }

  /** Ids of the cars driven on this screen. */
  private localIds(): number[] {
    if (this.party) return [];
    return this.split && this.role === 'solo' && this.mode === 'race' ? [this.localId, P2_ID] : [this.localId];
  }

  // ---------- Main loop ----------

  private frame = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    // The track editor covers the screen: a test drive parked behind it must
    // freeze, exactly like the menu does.
    const active = !this.menuOpen && !this.ui.hasOverlay && !this.ui.editorOpen
      && !this.ui.isRotationLocked && !this.replay;
    this.input.poll(active);
    this.renderer.setSplit(this.localIds().length > 1 && !this.replay);
    // A multiplayer room is a shared, live world: the host opening the menu
    // or the invite panel must not freeze everyone else's race (and a guest
    // can only join a running room if it keeps running). Only a solo game
    // pauses behind an overlay; in a room the local driver just lets go.
    const simulate = active || (this.role === 'host' && !this.ui.editorOpen);

    this.updatePitQtes(dt, active);

    if (simulate && this.role !== 'guest' && this.race) {
      const inputs = this.collectInputs(dt, active);
      this.race.update(dt, inputs);
      for (const input of inputs.values()) {
        input.pitToggle = false;
        input.pitQte = QTE_NONE;
      }
      this.snapshot = this.race.snapshot();
      if (this.p2p) {
        for (const car of this.snapshot.cars) {
          const ping = this.pings.get(car.id);
          if (ping !== undefined) car.ping = ping;
        }
        // 33 ms snapshots (30 Hz) feed the guests' interpolation buffers with
        // fine enough steps that the render delay can stay under ~100 ms.
        if (now - this.lastBroadcast > 33) {
          this.p2p.send(null, { type: 'state', snapshot: this.snapshot });
          this.lastBroadcast = now;
        }
        if (now - this.lastPing > 2000) {
          this.p2p.send(null, { type: 'ping', t: now });
          this.lastPing = now;
        }
      }
      this.playSessionSounds(this.snapshot);
    }

    // Guests always stream their input — a released, all-zero input while a
    // menu is open — so the host never keeps a stale throttle held down.
    if (this.role === 'guest' && this.p2p && !this.spectator && now - this.lastInputSend > 33) {
      const input = active ? this.localInput() : emptyInput();
      this.p2p.sendToHost({
        type: 'input', seq: ++this.seq, throttle: input.throttle,
        brake: input.brake, laneChangeHeld: input.laneChangeHeld, horn: input.horn,
        ...(this.qteGrade !== QTE_NONE ? { qte: [this.qteSeq, this.qteGrade] as [number, number] } : {}),
      });
      this.lastInputSend = now;
    }

    if (this.replay) {
      this.renderReplay(dt);
      requestAnimationFrame(this.frame);
      return;
    }

    // The party host's screen is a TV broadcast of the race.
    if (this.party && this.snapshot) {
      this.renderBroadcast(dt);
      this.returnToMenuWhenIdle();
      requestAnimationFrame(this.frame);
      return;
    }

    const local = this.snapshot ? this.localCar(this.snapshot) : undefined;
    // The guest's own car is predicted locally from live input at full frame
    // rate, so it answers the controller immediately like the host player's
    // car instead of a delayed remote one. Every arrival reconciles it back
    // toward the host's authoritative state.
    const predicted = active && this.role === 'guest' && this.carIdAssigned && !this.spectator && this.snapshot
      ? this.predictor.update(dt, this.localInput(), this.snapshot, this.track, now)
      : null;
    const driven = predicted ?? local;
    // A frozen frame (menu or editor open) must not leave the engine droning
    // at its last speed for as long as the overlay stays up.
    if (!active || !driven) this.sound.update(0, 0, 0, false, 0);
    else this.sound.update(
      driven.speed,
      this.input.input(0).throttle,
      driven.slide,
      this.snapshot?.safety.active ?? false,
      driven.gripLoad,
    );
    this.updateHorns(active, driven);

    if (this.snapshot) {
      if (this.role === 'guest') this.playSessionSounds(this.snapshot);
      this.checkResults(this.snapshot);
      this.updateHUD(this.snapshot);
      // Guests render from the interpolation buffer on a clock that trails
      // the host's simulation time, so cars glide between arrivals instead
      // of stepping at them — and immune to arrival jitter, because every
      // segment spans exactly the host time it covers. HUD and sounds still
      // use the newest snapshot.
      const view = this.role === 'guest' ? this.netBuffer.sample(dt, this.track) : null;
      // The F1 start lights are slow-changing, so they always come from the
      // newest snapshot rather than the delayed view.
      const startLights = this.snapshot.session.phase === 'countdown'
        && this.snapshot.session.type === 'race'
        ? this.snapshot.session.startLights
        : 0;
      let cars = view
        // Everyone else glides between the host's snapshots; our own car is
        // the locally predicted one.
        ? (predicted ? view.cars.map((c) => (c.id === this.localId ? predicted : c)) : view.cars)
        : this.snapshot.cars;
      const safety = view ? view.safety : this.snapshot.safety;
      this.recordReplay(dt, cars);
      if (this.mode === 'timetrial') cars = [...cars, ...this.timeTrial.visuals(this.snapshot.session.clock, this.track)];
      this.renderer.update(dt, cars, this.focusIds(), this.cameraModes, safety, startLights);
    } else {
      this.renderer.update(dt, [], this.focusIds(), this.cameraModes);
    }
    this.renderer.render();
    this.returnToMenuWhenIdle();
    requestAnimationFrame(this.frame);
  };

  /** True while there is something to drive or watch: a live session, a
   * race weekend between its sessions, or a guest's view of the host's room. */
  private hasDrivableSession(): boolean {
    if (this.role === 'guest') return !!this.snapshot;
    if (!this.sessionLive || !this.race) return false;
    if (this.race.weekendActive) return true;
    const phase = this.race.session.phase;
    // The party screen keeps the classification up until the host moves on.
    if (this.party) return phase !== 'idle';
    return phase !== 'idle' && phase !== 'finished';
  }

  /** The menu is the hub: with nothing running, closing the last panel
   * (results, invite, join, library…) lands back on it instead of on an
   * empty track with a HUD that has nothing to show. */
  private returnToMenuWhenIdle(): void {
    if (this.menuOpen || this.ui.hasOverlay || this.ui.editorOpen || this.replay) return;
    if (this.hasDrivableSession()) return;
    this.openMenu();
  }

  /** Cars the cameras follow: the local drivers, or the leader for a spectator. */
  private focusIds(): number[] {
    if (this.spectator) {
      const leader = this.snapshot?.cars.find((c) => c.position === 1);
      return [leader?.id ?? 0];
    }
    return this.localIds();
  }

  /** Every car's horn, heard from the local car: your own at full volume,
   * rivals fading with distance. */
  private updateHorns(active: boolean, listener: CarVisual | undefined): void {
    if (!active || !this.snapshot) { this.sound.horn(0); return; }
    const here = listener ? this.track.pointAt(listener.s, listener.lateral) : null;
    let level = active && this.input.input(0).horn ? 1 : 0;
    for (const car of this.snapshot.cars) {
      if (!car.horn || car.id === this.localId) continue;
      const at = car.deslotted ? car.world : this.track.pointAt(car.s, car.lateral);
      const distance = here ? Math.hypot(at.x - here.x, at.z - here.z) : Infinity;
      level = Math.max(level, hornLevel(car.id === P2_ID, distance));
    }
    this.sound.horn(level);
  }

  /**
   * Pit-crew dials of the local drivers: shown while their car stands in
   * its box, stopped with a fresh lane-change press or a tap on the dial.
   * The grade goes to the simulation (host) or to the host (guest).
   */
  private updatePitQtes(dt: number, active: boolean): void {
    const ids = this.localIds();
    for (let i = 0; i < 2; i++) {
      const dial = this.ui.pitQteDials[i];
      const car = i < ids.length && !this.spectator && this.snapshot
        ? this.snapshot.cars.find((c) => c.id === ids[i])
        : undefined;
      const inBox = active && !!car && car.pitTimer > 0 && !car.deslotted && !this.replay;
      const held = active && this.input.input(i).laneChangeHeld;
      // Key taps are latched by the input layer; held edges cover the
      // gamepad and the on-screen lane button.
      // Every latch is drained each frame (no short-circuit), so a stale
      // click or tap can never fire the next dial the moment it appears.
      const tapped = this.input.takeLanePress(i);
      const dialTapped = dial.takeTap();
      // The box lane drives itself, so player 1's left click is free to
      // stop the dial too.
      const clicked = i === 0 && this.input.takeClickPress();
      const press = (held && !this.qteLaneWasHeld[i]) || tapped || dialTapped || clicked;
      this.qteLaneWasHeld[i] = held;
      const grade = this.pitQtes[i].update(dt, inBox, inBox && press);
      if (grade !== QTE_NONE) {
        if (this.role === 'guest') {
          this.qteSeq++;
          this.qteGrade = grade;
        } else {
          this.pendingQte[i] = grade;
        }
        this.sound.play(grade >= 2 ? 'lane' : 'crash');
      }
      dial.update(inBox ? this.pitQtes[i].view() : null, car?.pitTimer ?? 0);
    }
  }

  /** Player 1's controls, also mirrored on the on-screen driver widgets. */
  private localInput(): CarInput {
    const input = this.input.input(0);
    this.ui.setDriverFeedback(input.throttle, input.laneChangeHeld, input.brake, input.horn);
    return input;
  }

  private collectInputs(dt: number, localActive = true): Map<number, CarInput> {
    const inputs = new Map<number, CarInput>();
    // The host's own car coasts while its driver is in a menu.
    if (!this.party) inputs.set(0, localActive ? this.localInput() : emptyInput());
    if (this.localIds().includes(P2_ID)) inputs.set(P2_ID, localActive ? this.input.input(1) : emptyInput());
    // Local pit-crew grades ride on the input of the step that follows.
    this.localIds().forEach((id, i) => {
      const input = inputs.get(id);
      if (input && this.pendingQte[i] !== QTE_NONE) input.pitQte = this.pendingQte[i];
      this.pendingQte[i] = QTE_NONE;
    });
    for (const [id, input] of this.remoteInputs) inputs.set(id, input);
    if (this.race) {
      for (const [id, driver] of this.aiDrivers) {
        const car = this.race.getCar(id);
        // The session tells the robots how much race is left, so they only
        // box when a stop is actually needed to reach the flag.
        if (car) inputs.set(id, driver.update(car, this.track, this.race.cars, dt, this.race.session));
      }
    }
    return inputs;
  }

  private playSessionSounds(snap: RaceSnapshot): void {
    const session = snap.session;
    if (session.phase === 'countdown') {
      if (session.type === 'race') {
        // F1 start: one low beep as each red light comes on, then GO at the
        // (random) lights-out moment.
        this.lastCountdownBeep = 0;
        if (session.startLights > this.lastLightsBeep) {
          this.lastLightsBeep = session.startLights;
          this.sound.play('light');
        }
      } else {
        const n = Math.ceil(session.countdown);
        if (n !== this.lastCountdownBeep && n > 0) {
          this.lastCountdownBeep = n;
          this.sound.play('countdown');
        }
      }
    } else if (session.phase === 'running') {
      if (this.lastLightsBeep > 0) {
        this.lastLightsBeep = 0;
        this.sound.play('go');
      } else if (this.lastCountdownBeep > 0) {
        this.lastCountdownBeep = 0;
        this.sound.play('go');
      }
    }
    // Event cues also run while the lights are still on: a jump start is
    // demoted mid-countdown and its chime must not wait for — and then be
    // mistaken for something at — lights out.
    if (session.phase === 'countdown' || session.phase === 'running') {
      for (const ev of snap.events) {
        if (ev.id <= this.lastEventId) continue;
        this.lastEventId = ev.id;
        if (ev.kind === 'penalty' || ev.kind === 'warn') this.sound.play('crash');
        else if (ev.text.includes('switches to lane') || ev.text.includes('turns into the box lane')) {
          this.sound.play('lane');
        } else if (ev.text.includes('finishes P') || ev.text === 'Race complete!' || ev.text === 'Session complete') {
          this.sound.play('finish');
        }
      }
    }
    if (session.phase === 'running') {
      if (snap.safety.active && !this.wasSafetyActive) this.sound.play('penalty');
      this.wasSafetyActive = snap.safety.active;
    }
  }

  private localCar(snap?: RaceSnapshot): CarVisual | undefined {
    return (snap ?? this.snapshot)?.cars.find((c) => c.id === this.localId);
  }

  private checkResults(snap: RaceSnapshot): void {
    // A session that has just gone live (countdown) closes any open modal on
    // the host as well — guests already do this in the state handler. The
    // weekend can auto-start the race while the qualifying results are open.
    if (snap.session.phase === 'countdown' && this.ui.hasOverlay && !this.menuOpen) {
      this.ui.closeModal();
    }
    // A finished championship race is scored at once, even with the menu up.
    if (snap.session.phase === 'finished' && snap.session.type === 'race'
      && this.championshipLive && this.championship && this.role !== 'guest') {
      const robots = new Set(snap.session.results.filter((r) => r.carId >= AI_BASE).map((r) => r.carId));
      this.championship = recordRound(this.championship, snap.session.results, robots);
      saveChampionship(this.championship);
      this.championshipLive = false;
      this.championshipScored = true;
    }
    // The party screen shows its own broadcast classification instead.
    if (this.party) return;
    if (snap.session.phase === 'finished' && !this.resultShown && !this.menuOpen) {
      this.resultShown = true;
      const wk = snap.weekend;
      this.ui.showResults(
        snap.session.results, snap.session.type, this.localId,
        wk.active && wk.stage === 'grid'
          ? {
            readyCount: wk.readyCarIds.length,
            humans: wk.humanCarIds.length,
            youReady: wk.readyCarIds.includes(this.localId),
            autoIn: wk.autoIn,
          }
          : undefined,
        this.resultsExtra(snap),
      );
    } else if (snap.session.phase !== 'finished') {
      this.resultShown = false;
    }
  }

  /** Replay, championship and rematch additions to the results screen. */
  private resultsExtra(snap: RaceSnapshot): ResultsExtra {
    const extra: ResultsExtra = { buttons: [] };
    if (this.replayRecorder.length > 30) {
      const photo = photoFinish(this.replayRecorder.take());
      extra.buttons!.push({ action: 'replay', label: photo ? `Photo finish! (${photo.gap.toFixed(3)} s)` : 'Watch replay' });
    }
    if (snap.session.type === 'race' && this.championshipScored && this.championship) {
      const me = driverKey({ name: this.profile.name, carId: this.localId }, false);
      const done = isFinished(this.championship);
      extra.html = `<h3 style="margin-top:14px">${done ? 'Final standings' : 'Championship standings'} — ${this.championship.name}</h3>${championshipTableHtml(this.championship, me)}`;
      extra.hideNext = true;
      if (!done) extra.buttons!.unshift({ action: 'champ-start', label: `Next round (${this.championship.round + 1}/${this.championship.rounds.length})`, primary: true });
    }
    if (this.role === 'guest' && snap.session.type === 'race') {
      extra.hideNext = true;
      if (!this.spectator) extra.buttons!.push({ action: 'rematch', label: 'Vote for a rematch', primary: true });
    }
    return extra;
  }

  private updateHUD(snap: RaceSnapshot): void {
    const local = this.localCar(snap);
    const cornerLimit = local && !local.deslotted && !local.inPit
      ? this.track.cornerSpeedLimit(this.track.wrapS(local.s + local.speed * 0.16))
      : Infinity;
    let nextLaneChange: { distance: number; dir: -1 | 0 | 1 } | null = null;
    if (local && !local.deslotted) {
      for (const zone of this.track.laneChangeZones) {
        const distance = this.track.forwardDistance(local.s, zone.s);
        if (!nextLaneChange || distance < nextLaneChange.distance) {
          nextLaneChange = { distance, dir: zone.dir };
        }
      }
      if (nextLaneChange && nextLaneChange.distance > 140) nextLaneChange = null;
    }
    const mine = this.localIds();
    const standings = [...snap.cars].sort((a, b) => a.position - b.position).map((c) => ({
      id: c.id, name: c.name, colorIndex: c.colorIndex,
      position: c.position, lap: c.lap, bestLap: c.bestLap, lastLap: c.lastLap,
      prefix: mine.includes(c.id) ? 'me' : 'other',
      ping: c.ping,
      ...(snap.session.joker && snap.session.type === 'race' ? { jokerDone: !!c.jokerDone } : {}),
    }));
    // Time trial: the live gap to the ghost, and a fresh ghost when a lap beats it.
    let timeTrial: { delta: number | null; vs: string } | null = null;
    if (this.mode === 'timetrial' && local && this.role === 'solo') {
      if (snap.session.phase === 'running') {
        const best = this.timeTrial.update(snap.session.clock, local, this.track, this.profile);
        if (best) {
          this.ui.toast(`New best lap ${best.lapTime.toFixed(3)} s — saved as your ghost`, 'good');
          this.sound.play('finish');
        }
      }
      const target = this.timeTrial.target;
      timeTrial = {
        delta: this.timeTrial.delta(snap.session.clock, local, this.track),
        vs: target ? target.label : 'no ghost yet — set a lap',
      };
    }
    const wk = snap.weekend;
    this.ui.updateHUD({
      mapName: this.map.name,
      theme: this.map.theme,
      session: snap.session,
      safety: snap.safety,
      speed: local?.speed ?? 0,
      maxSpeed: PHYSICS.maxSpeed,
      draft: local?.draft ?? 0,
      tandem: local?.tandem ?? 0,
      gamepadConnected: this.input.gamepadConnected(0),
      cornerLimit,
      lap: local?.lap ?? 0,
      totalLaps: snap.session.totalLaps,
      bestLap: local?.bestLap ?? 0,
      lastLap: local?.lastLap ?? 0,
      position: local?.position ?? 1,
      carCount: snap.cars.length,
      lane: local?.lane ?? 0,
      inPit: local?.inPit ?? false,
      deslotted: local?.deslotted ?? false,
      penalties: local?.penalties ?? 0,
      wear: local?.wear ?? 0,
      fuel: local?.fuel ?? 1,
      pitRequest: local?.pitRequest ?? false,
      pitTimer: local?.pitTimer ?? 0,
      joker: snap.session.joker && local ? (local.jokerDone ? 'done' : 'todo') : null,
      pitLine: local && local.inPit ? (local.lane === this.track.pitLane2 ? 2 : 1) : 0,
      pitLineHint: !!local && local.lane === this.track.pitLane && local.pitTimer <= 0
        && this.track.inPitZone(local.s)
        && this.track.forwardDistance(local.s, this.track.pitSwitchS)
          < this.track.forwardDistance(this.track.pitEntryS, this.track.pitSwitchS),
      localName: this.profile.name,
      isHost: this.role === 'host',
      role: this.role,
      // No car of ours in a running race: we were benched at the grid, or
      // we only came to watch.
      spectating: this.spectator || (!local && (this.role !== 'guest' || this.carIdAssigned)
        && snap.session.type === 'race' && snap.session.phase !== 'idle' && snap.cars.length > 0),
      soundEnabled: this.sound.enabled,
      netStatus: this.role === 'host'
        ? `Host · ${this.peerCars.size} rival(s)${this.spectators.size ? ` · ${this.spectators.size} watching` : ''}`
        : this.role === 'guest' ? (this.reconnecting ? 'Reconnecting…' : this.spectator ? 'Watching' : 'Connected') : this.split ? 'Split screen' : 'Solo',
      cameraMode: this.cameraModes[0],
      testingCustom: !!this.testMap,
      nextLaneChange,
      jumpStart: local?.jumpStart ?? false,
      events: snap.events,
      standings,
      timeTrial,
      weekend: {
        active: wk.active,
        stage: wk.stage,
        ready: wk.active && (wk.stage === 'practice' || wk.stage === 'grid')
          ? {
            youReady: wk.readyCarIds.includes(this.localId),
            readyCount: wk.readyCarIds.length,
            humans: wk.humanCarIds.length,
            autoIn: wk.autoIn,
          }
          : null,
      },
    });
    const p2 = mine.includes(P2_ID) && !this.menuOpen ? snap.cars.find((c) => c.id === P2_ID) : undefined;
    if (p2) {
      const mode = this.cameraModes[1];
      this.ui.p2Hud.update({
        name: p2.name, speed: p2.speed, lap: p2.lap, totalLaps: snap.session.totalLaps,
        position: p2.position, carCount: snap.cars.length, bestLap: p2.bestLap, fuel: p2.fuel,
        wear: p2.wear, deslotted: p2.deslotted, pitRequest: p2.pitRequest, inPit: p2.inPit,
        joker: snap.session.joker && snap.session.type === 'race' ? (p2.jokerDone ? 'done' : 'todo') : null,
        cameraLabel: mode === 'driver' ? 'Cockpit' : mode === 'follow' ? 'Follow' : 'Overview',
      });
    } else {
      this.ui.p2Hud.hide();
    }
  }

  private toggleCamera(player = 0): void {
    const camera = this.renderer.cameras[player] ?? this.renderer.camera;
    this.cameraModes[player] = camera.toggle();
  }

  private remoteInput(carId: number): CarInput {
    let input = this.remoteInputs.get(carId);
    if (!input) {
      input = emptyInput();
      this.remoteInputs.set(carId, input);
    }
    return input;
  }

  // ---------- Party broadcast ----------

  /**
   * One frame of the party host's TV picture: live timing, the moments
   * feed, the auto-director's camera, highlight replays, the focused car's
   * engine note and the broadcast graphics.
   */
  private renderBroadcast(dt: number): void {
    const snap = this.snapshot!;
    const session = snap.session;
    this.checkResults(snap);
    this.timing.update(session.clock, snap.cars, this.track.length);
    for (const moment of this.feed.update(snap)) {
      const car = snap.cars.find((c) => c.id === moment.carId);
      this.ui.broadcast.pushMoment(moment, car?.colorIndex);
      this.director.notify(moment);
      if (moment.replay) this.queueHighlight(moment);
    }
    const call = this.director.update(dt, snap, this.timing);
    if (call.cut !== this.lastDirectorCut) {
      this.lastDirectorCut = call.cut;
      this.bcCut++;
    }
    this.recordReplay(dt, snap.cars);
    if (session.phase !== 'running') {
      // Replays belong to a running race; a new start or the flag ends them.
      if (this.bcReplay) this.bcCut++;
      this.bcReplay = null;
      this.bcPending = null;
    }
    this.startPendingHighlight();

    let cars = snap.cars;
    let safety = snap.safety;
    let shot: BroadcastShot = call.shot;
    let focusId = call.carId;
    let otherId = call.otherId;
    let replayLabel: string | null = null;
    if (this.bcReplay) {
      const r = this.bcReplay;
      r.player.advance(dt);
      const view = r.player.sample(this.track);
      cars = view.cars;
      safety = view.safety ?? safety;
      shot = 'tv';
      focusId = r.focus;
      otherId = r.other;
      replayLabel = r.label;
      if (r.player.done) {
        this.bcReplay = null;
        this.bcCut++;
      }
    }
    const leader = [...cars].filter((c) => !c.ghost).sort((a, b) => a.position - b.position)[0];
    const focusCar = cars.find((c) => c.id === focusId) ?? leader;
    this.renderer.setBroadcast({ shot, otherId, cut: this.bcCut });
    const mode = shot === 'onboard' ? 'driver' : shot === 'overview' ? 'overview' : 'follow';
    const startLights = session.phase === 'countdown' && session.type === 'race' ? session.startLights : 0;
    this.renderer.update(dt, cars, [focusCar?.id ?? -1], [mode], safety, startLights);
    this.renderer.render();

    // The big screen hears the car on camera (silent from the overview and in replays).
    const hearing = !this.menuOpen && !this.ui.hasModal && !this.bcReplay && shot !== 'overview' && !!focusCar
      && session.phase === 'running';
    if (hearing && focusCar) {
      this.sound.update(focusCar.speed, focusCar.speed > 2 ? 0.7 : 0, focusCar.slide, snap.safety.active, focusCar.gripLoad);
    } else {
      this.sound.update(0, 0, 0, false, 0);
    }
    this.updateHorns(hearing, focusCar);

    const humans = new Set(snap.weekend.humanCarIds);
    this.ui.broadcast.update({
      snap,
      mapName: this.map.name,
      rows: this.timing.rows(snap.cars, this.track.length),
      call: this.bcReplay ? { ...call, carId: focusId, otherId, caption: replayLabel ?? call.caption } : call,
      pinned: this.director.pinned,
      join: this.partyRoom,
      replay: replayLabel,
      robots: new Set(snap.cars.filter((c) => !humans.has(c.id)).map((c) => c.id)),
    });
  }

  /** A big moment: replay it a couple of seconds later, once it has played out live. */
  private queueHighlight(moment: BroadcastMoment): void {
    const session = this.snapshot?.session;
    if (!session || session.phase !== 'running' || moment.carId === null) return;
    // The first seconds after lights out are one long scramble: show it live.
    if (session.type === 'race' && session.clock < 10) return;
    if (this.bcReplay || this.bcPending || session.clock - this.lastHighlight < HIGHLIGHT_GAP) return;
    // No replay over the finish: the last lap belongs to live pictures.
    const leader = this.snapshot!.cars.find((c) => c.position === 1);
    if (session.type === 'race' && session.totalLaps > 0 && leader && leader.lap >= session.totalLaps) return;
    this.lastHighlight = session.clock;
    this.bcPending = {
      focus: moment.carId, other: moment.otherId ?? null,
      label: `${moment.title} · ${moment.text}`,
      at: this.replayClock, fireAt: performance.now() + 2600,
    };
  }

  private startPendingHighlight(): void {
    const pending = this.bcPending;
    if (!pending || this.bcReplay || performance.now() < pending.fireAt || this.menuOpen) return;
    this.bcPending = null;
    const frames = this.replayRecorder.take().filter((f) => f.t >= pending.at - 3.5 && f.t <= pending.at + 1.8);
    if (frames.length < 20) return;
    const player = new ReplayPlayer(frames);
    player.speed = 0.55;
    this.bcReplay = { player, focus: pending.focus, other: pending.other, label: pending.label };
    this.bcCut++;
  }

  /** Party: leave the broadcast state of a previous room behind. */
  private resetBroadcast(): void {
    this.timing.reset();
    this.feed.reset();
    this.director = new BroadcastDirector();
    this.bcReplay = null;
    this.bcPending = null;
    this.lastHighlight = -Infinity;
    this.lastDirectorCut = -1;
    this.bcCut++;
  }

  /** Start party mode: host a room on this screen, without a car. */
  private startParty(): void {
    this.spectatorJoin = false;
    this.setupNetwork('host', {}, false, true);
    this.openMenu();
    void this.openPartyRoom();
  }

  /** Party: open the PeerJS room whose link the QR code carries. */
  private async openPartyRoom(): Promise<void> {
    const p2p = this.p2p;
    if (!p2p || !this.party) return;
    this.partyRoom = null;
    this.partyError = null;
    this.refreshMenu();
    try {
      const code = await p2p.hostRoom();
      if (this.p2p !== p2p || !this.party) return;
      this.partyRoom = { code, link: roomLink(code, location.origin + location.pathname) };
    } catch (err) {
      if (this.p2p !== p2p || !this.party) return;
      this.partyError = `Could not open a room: ${(err as Error).message}`;
    }
    this.refreshMenu();
  }

  // ---------- Instant replay ----------

  /** Keep the last seconds of a live session for the instant replay. */
  private recordReplay(dt: number, cars: CarVisual[]): void {
    const phase = this.snapshot?.session.phase;
    if (phase === 'countdown') {
      this.replayRecorder.clear();
      this.replayClock = 0;
      return;
    }
    if (phase !== 'running' && phase !== 'finished') return;
    this.replayClock += dt;
    this.replayRecorder.record(this.replayClock, cars, this.snapshot?.safety);
  }

  private startReplay(): void {
    const frames = this.replayRecorder.take();
    if (frames.length < 10) { this.ui.toast('Nothing recorded yet', 'warn'); return; }
    const photo = photoFinish(frames);
    const player = new ReplayPlayer(frames);
    if (photo) {
      // Photo finish: slow motion from just before the line.
      player.seek(photo.t - 2.5);
      player.speed = 0.25;
      this.replayFocus = photo.first;
    } else {
      player.seek(player.end - 15);
      this.replayFocus = this.localIds()[0] >= 0 ? this.localId : frames[0].cars[0]?.id ?? 0;
    }
    this.replay = player;
    this.renderer.setSplit(false);
    this.ui.closeModal();
    this.ui.setHudVisible(false);
    this.ui.p2Hud.hide();
    this.ui.replayBar.show(photo ? `PHOTO FINISH · ${photo.gap.toFixed(3)} s` : 'REPLAY');
  }

  private renderReplay(dt: number): void {
    const player = this.replay!;
    player.advance(dt);
    const view = player.sample(this.track);
    this.sound.update(0, 0, 0, false, 0);
    this.sound.horn(0);
    this.renderer.update(dt, view.cars, this.replayFocus, this.cameraModes[0], view.safety);
    this.renderer.render();
    this.ui.replayBar.update(player.time, player.start, player.end, player.paused, player.speed);
  }

  private stopReplay(): void {
    if (!this.replay) return;
    this.replay = null;
    this.ui.replayBar.hide();
    this.ui.setHudVisible(true);
    // Bring the results back.
    this.resultShown = false;
  }

  // ---------- Network ----------

  private setupNetwork(
    role: 'host' | 'guest', prefill: { invite?: string; room?: string } = {}, showPanel = true, party = false,
  ): void {
    this.p2p?.close();
    this.role = role;
    this.party = party && role === 'host';
    this.partyRoom = null;
    this.partyError = null;
    this.hostParty = false;
    this.director.pinned = null;
    this.ui.setBroadcastMode(this.party);
    if (!this.party) this.renderer.setBroadcast(null);
    this.resetBroadcast();
    this.mode = 'race';
    this.split = false;
    this.input.split = false;
    this.peerCars.clear();
    this.peerProfiles.clear();
    this.spectators.clear();
    this.peerTokens.clear();
    this.parkedCars.clear();
    this.pings.clear();
    this.rematchVotes.clear();
    this.lobbyReady.clear();
    this.hostName = '';
    this.hostSetup = null;
    this.sharedSetup = role === 'guest' || localStorage.getItem('slotcar.sharedSetup') !== 'off';
    this.carIdAssigned = false;
    this.spectator = false;
    this.reconnecting = false;
    this.remoteInputs.clear();
    this.localId = 0;
    this.p2p = new P2P({
      onMessage: (peer, msg) => this.onNetMessage(peer, msg),
      onConnected: (peer) => this.onPeerConnected(peer),
      onDisconnected: (peer) => this.onPeerDisconnected(peer),
      onLog: (text) => this.ui.setNetLog(text),
      onHostLost: () => { void this.reconnectToHost(); },
    });
    this.p2p.role = role;
    this.menuOpen = false;
    this.ui.hideMenu();
    this.loadMap(this.map);
    if (showPanel) this.ui.showNetwork(role, this.peerNameList(), P2P.useStun, prefill);
  }

  /**
   * Guest arriving through a `#room=` link: connect in the background and go
   * straight to the menu, so the driver can pick a name, colour and car while
   * the host gets the race ready. Progress shows as toasts; only a failed
   * join falls back to the room panel, where the code can be tried again.
   */
  private async joinRoomFromLink(code: string): Promise<void> {
    this.spectatorJoin = false;
    this.setupNetwork('guest', {}, false);
    this.openMenu();
    const p2p = this.p2p;
    this.ui.setNetLog(`Joining room ${code}…`);
    try {
      await p2p?.joinRoom(code);
    } catch (err) {
      if (this.p2p !== p2p || this.role !== 'guest') return;
      this.ui.toast(`Could not join room ${code}: ${(err as Error).message}`, 'warn');
      this.menuOpen = false;
      this.ui.hideMenu();
      this.ui.showNetwork('guest', this.peerNameList(), P2P.useStun, { room: code });
    }
  }

  /** A guest's identity for reconnecting: kept per browser tab. */
  private netToken(): string {
    const KEY = 'slotcar.netToken';
    try {
      let token = sessionStorage.getItem(KEY);
      if (!token) {
        token = Math.random().toString(36).slice(2) + Date.now().toString(36);
        sessionStorage.setItem(KEY, token);
      }
      return token;
    } catch {
      return 'tab-' + Math.random().toString(36).slice(2);
    }
  }

  /** Guest: the host link dropped — try the room again a few times. */
  private async reconnectToHost(): Promise<void> {
    const p2p = this.p2p;
    const code = p2p?.joinedRoom;
    if (!p2p || this.role !== 'guest' || this.reconnecting) return;
    if (!code) {
      this.ui.toast('Lost the connection to the host. Ask for a new invite link.', 'warn');
      return;
    }
    this.reconnecting = true;
    for (let attempt = 1; attempt <= 5; attempt++) {
      await new Promise((r) => window.setTimeout(r, 1500 + attempt * 1000));
      if (this.p2p !== p2p || this.role !== 'guest') return;
      this.ui.toast(`Reconnecting to room ${code}… (try ${attempt}/5)`, 'info');
      try {
        await p2p.joinRoom(code);
        this.reconnecting = false;
        this.ui.toast('Reconnected', 'good');
        return;
      } catch { /* next attempt */ }
    }
    this.reconnecting = false;
    this.ui.toast('Could not reconnect — the host may have left.', 'warn');
  }

  private onPeerConnected(peerId: number): void {
    if (peerId > 0 && this.p2p) {
      this.p2p.send(peerId, { type: 'map', map: this.map });
      this.ui.setNetPeers(this.peerNameList());
      this.ui.toast(`Player ${peerId} connected`, 'good');
    } else if (peerId === -1 && this.p2p) {
      this.p2p.sendToHost({
        type: 'hello', name: this.profile.name,
        colorIndex: this.profile.colorIndex, design: this.profile.design, setup: this.profile.setup,
        token: this.netToken(), spectator: this.spectatorJoin,
      });
      this.ui.setNetLog(this.spectatorJoin ? 'Connected to host — joining as a spectator.' : 'Connected to host — waiting for your car assignment.');
    }
  }

  private onPeerDisconnected(peerId: number): void {
    const watcher = this.spectators.get(peerId);
    if (watcher !== undefined) {
      this.spectators.delete(peerId);
      this.ui.setNetPeers(this.peerNameList());
      this.ui.updateMenuPlayers(this.menuData());
      this.ui.toast(`${watcher} stopped watching`);
      return;
    }
    const carId = this.peerCars.get(peerId);
    const name = this.peerProfiles.get(peerId)?.name ?? `Player ${peerId}`;
    const token = this.peerTokens.get(peerId);
    this.peerCars.delete(peerId);
    this.peerProfiles.delete(peerId);
    this.peerTokens.delete(peerId);
    this.rematchVotes.delete(peerId);
    if (carId !== undefined && this.lobbyReady.delete(carId)) this.broadcastLobby();
    if (carId !== undefined) {
      this.remoteInputs.delete(carId);
      this.pings.delete(carId);
      // Their car stays on the grid but no longer counts as a waiting human,
      // otherwise the weekend's READY gate could never complete. They can
      // reclaim it by reconnecting from the same tab for a while.
      const car = this.race?.getCar(carId);
      if (car) car.robot = true;
      if (token) this.parkedCars.set(token, { carId, until: Date.now() + RECONNECT_GRACE_MS });
    }
    this.ui.setNetPeers(this.peerNameList());
    this.ui.toast(`${name} left${token && carId !== undefined ? ' — their car waits two minutes for them to reconnect' : ''}`, 'warn');
    this.ui.updateMenuPlayers(this.menuData());
  }

  /** Host: a returning guest's car, if their token still holds one. */
  private reclaimCar(token: string | undefined, peerId: number): number | undefined {
    if (!token) return undefined;
    // Still connected under an old peer id (the drop has not been noticed yet).
    for (const [oldPeer, t] of this.peerTokens) {
      if (t !== token || oldPeer === peerId) continue;
      const carId = this.peerCars.get(oldPeer);
      this.peerCars.delete(oldPeer);
      this.peerProfiles.delete(oldPeer);
      this.peerTokens.delete(oldPeer);
      if (carId !== undefined && this.race?.getCar(carId)) return carId;
    }
    const parked = this.parkedCars.get(token);
    this.parkedCars.delete(token);
    if (parked && parked.until > Date.now() && this.race?.getCar(parked.carId)) return parked.carId;
    return undefined;
  }

  private onNetMessage(peerId: number, msg: NetMessage): void {
    switch (msg.type) {
      case 'hello': {
        if (this.role !== 'host' || !this.p2p || this.peerCars.has(peerId) || this.spectators.has(peerId)) return;
        if (msg.spectator) {
          const name = cleanName(msg.name) || 'Spectator';
          this.spectators.set(peerId, name);
          this.p2p.send(peerId, { type: 'map', map: this.map });
          this.p2p.send(peerId, {
            type: 'welcome', carId: SPECTATOR_ID, hostName: this.party ? 'Party' : this.profile.name,
            spectator: true, party: this.party,
          });
          this.ui.updateMenuPlayers(this.menuData());
          this.ui.setNetPeers(this.peerNameList());
          this.ui.toast(`${name} is watching`, 'good');
          return;
        }
        const reclaimed = this.reclaimCar(msg.token, peerId);
        const carId = reclaimed ?? this.nextCarId++;
        // Older clients send only a name; their paint follows the car number.
        const profile = sanitizeProfile({
          name: msg.name,
          colorIndex: msg.colorIndex ?? carId % CAR_COLORS.length,
          design: msg.design,
          setup: msg.setup,
        });
        this.peerCars.set(peerId, carId);
        this.peerProfiles.set(peerId, profile);
        if (msg.token) this.peerTokens.set(peerId, msg.token);
        // A guest can arrive at any time: between sessions they take the next
        // grid slot, mid-session they roll out of their pit box.
        const live = this.race?.session.phase === 'running';
        if (reclaimed !== undefined) {
          const car = this.race?.getCar(carId);
          if (car) car.robot = false;
        } else {
          this.race?.addCar(carId, profile.name, profile.colorIndex, false, profile.design, this.peerSetup(peerId));
        }
        // Map first, then the welcome: loading the map resets the guest's
        // view, and the car id must survive that.
        this.p2p.send(peerId, { type: 'map', map: this.map });
        this.p2p.send(peerId, {
          type: 'welcome', carId, hostName: this.party ? 'Party' : this.profile.name,
          rejoined: reclaimed !== undefined, party: this.party,
        });
        this.p2p.send(peerId, { type: 'setup', setup: this.roomSetup(), shared: this.sharedSetup });
        this.ui.setNetPeers(this.peerNameList());
        this.ui.toast(
          reclaimed !== undefined ? `${profile.name} reconnected — back in their car`
            : live ? `${profile.name} joined mid-session — out of the pit lane` : `${profile.name} joined as car ${carId + 1}`,
          'good',
        );
        this.ui.updateMenuPlayers(this.menuData());
        break;
      }
      case 'profile': {
        // A guest changed name / paint / body / setup in their menu.
        const carId = this.peerCars.get(peerId);
        if (carId === undefined) return;
        const profile = sanitizeProfile(msg);
        this.peerProfiles.set(peerId, profile);
        const car = this.race?.getCar(carId);
        if (car) {
          car.name = profile.name;
          car.colorIndex = profile.colorIndex;
          car.design = profile.design;
          // With a shared setup the car keeps the host's magnet and gearing.
          car.setup = this.peerSetup(peerId);
        }
        this.ui.setNetPeers(this.peerNameList());
        this.ui.updateMenuPlayers(this.menuData());
        break;
      }
      case 'welcome':
        if (this.role === 'guest') {
          this.localId = msg.carId;
          this.hostName = msg.hostName;
          this.hostParty = !!msg.party;
          this.carIdAssigned = true;
          this.spectator = !!msg.spectator;
          this.ui.setNetLog(msg.spectator ? 'You are watching the race.'
            : msg.rejoined ? `Reconnected — back in car ${msg.carId + 1}.` : `You are racing as car ${msg.carId + 1}.`);
          this.ui.updateMenuPlayers(this.menuData());
        }
        break;
      case 'map':
        if (this.role === 'guest') {
          const changed = this.map.id !== msg.map.id;
          this.testMap = null;
          this.loadMap(msg.map);
          if (changed && this.carIdAssigned) this.ui.toast(`The host picked ${msg.map.name}`, 'info');
          this.refreshMenu();
        }
        break;
      case 'setup':
        if (this.role === 'guest') {
          const shared = msg.shared !== false;
          if (this.hostSetup && shared !== this.sharedSetup) {
            this.ui.toast(shared ? 'The host set one setup for every car' : 'The host lets every driver tune their own car', 'info');
          }
          this.hostSetup = sanitizeSetup(msg.setup);
          this.sharedSetup = shared;
          this.refreshMenu();
        }
        break;
      case 'state':
        if (this.role === 'guest') {
          const at = performance.now();
          // A guest still customising in the menu is put on the grid when
          // the host starts a session, so the lights never go out unseen.
          if (msg.snapshot.session.phase === 'countdown' && this.snapshot?.session.phase !== 'countdown'
            && this.menuOpen && !this.spectator && !this.ui.hasModal && !this.ui.editorOpen) {
            this.menuOpen = false;
            this.ui.hideMenu();
          }
          this.snapshot = msg.snapshot;
          this.netBuffer.push(msg.snapshot, at);
          // The newest visual for our own car also steers its prediction.
          if (this.carIdAssigned && !this.spectator) {
            const own = msg.snapshot.cars.find((c) => c.id === this.localId);
            if (own) this.predictor.reconcile(own, this.track, at);
          }
          if (msg.snapshot.session.phase !== 'idle' && msg.snapshot.session.phase !== 'finished'
            && this.ui.hasOverlay && !this.menuOpen) this.ui.closeModal();
        }
        break;
      case 'input': {
        const carId = this.peerCars.get(peerId);
        if (carId === undefined) return;
        const input = this.remoteInput(carId);
        input.throttle = msg.throttle;
        input.brake = msg.brake;
        input.laneChangeHeld = msg.laneChangeHeld;
        input.horn = !!msg.horn;
        if (Array.isArray(msg.qte) && msg.qte[0] !== this.qteSeen.get(carId)) {
          this.qteSeen.set(carId, msg.qte[0]);
          input.pitQte = Math.max(0, Math.min(3, Math.round(Number(msg.qte[1]) || 0)));
        }
        break;
      }
      case 'ready': {
        // Guest READY toggles arrive here; the host owns the weekend state.
        const carId = this.peerCars.get(peerId);
        if (carId === undefined) return;
        this.race?.setReady(carId, msg.ready);
        this.closeOverlayForLaunch();
        break;
      }
      case 'ping':
        if (this.role === 'guest') this.p2p?.sendToHost({ type: 'pong', t: msg.t });
        break;
      case 'pong': {
        const carId = this.peerCars.get(peerId);
        if (carId !== undefined) this.pings.set(carId, Math.max(0, performance.now() - msg.t));
        break;
      }
      case 'rematch':
        if (this.role === 'host') this.onRematchVote(peerId, msg.want);
        break;
      case 'lobby-ready': {
        const carId = this.peerCars.get(peerId);
        if (this.role !== 'host' || carId === undefined) return;
        if (msg.ready) this.lobbyReady.add(carId); else this.lobbyReady.delete(carId);
        const name = this.peerProfiles.get(peerId)?.name ?? `Player ${carId + 1}`;
        const info = this.lobbyInfo();
        if (msg.ready && info) {
          this.ui.toast(info.readyCount >= info.guests
            ? `${name} is READY — every guest is set`
            : `${name} is READY (${info.readyCount}/${info.guests})`, 'good');
        }
        this.broadcastLobby();
        this.refreshMenu();
        break;
      }
      case 'lobby':
        if (this.role === 'guest') {
          this.lobbyReady = new Set(Array.isArray(msg.ready) ? msg.ready.filter((n) => Number.isFinite(n)) : []);
          if (msg.nudge && !this.spectator && !this.lobbyReady.has(this.localId)) {
            this.ui.toast('The host wants to start — open the menu and press READY', 'warn');
          }
          this.refreshMenu();
        }
        break;
    }
  }

  /** Host: when every racing guest asks for a rematch, start one. */
  private onRematchVote(peerId: number, want: boolean): void {
    if (!this.peerCars.has(peerId)) return;
    if (want) this.rematchVotes.add(peerId); else this.rematchVotes.delete(peerId);
    // A rematch vote is a READY for the next race as well.
    const voterCar = this.peerCars.get(peerId);
    if (voterCar !== undefined) {
      if (want) this.lobbyReady.add(voterCar); else this.lobbyReady.delete(voterCar);
      this.broadcastLobby();
    }
    const name = this.peerProfiles.get(peerId)?.name ?? 'A guest';
    const needed = this.peerCars.size;
    if (!want) return;
    if (this.rematchVotes.size < needed) {
      this.ui.toast(`${name} wants a rematch (${this.rematchVotes.size}/${needed}) — press Race again to start it`, 'info');
      return;
    }
    this.ui.toast('Everyone wants a rematch — lights in 4 seconds', 'good');
    window.clearTimeout(this.rematchTimer);
    this.rematchTimer = window.setTimeout(() => {
      if (this.role !== 'host' || this.race?.session.phase !== 'finished' || this.ui.editorOpen) return;
      this.startSession('race');
    }, 4000);
  }

  private leaveNetwork(): void {
    this.p2p?.close();
    this.p2p = null;
    this.role = 'solo';
    const wasParty = this.party;
    this.party = false;
    this.partyRoom = null;
    this.partyError = null;
    this.hostParty = false;
    this.ui.setBroadcastMode(false);
    this.renderer.setBroadcast(null);
    this.localId = 0;
    this.carIdAssigned = false;
    this.spectator = false;
    this.spectatorJoin = false;
    this.reconnecting = false;
    this.testMap = null;
    this.peerCars.clear();
    this.peerProfiles.clear();
    this.spectators.clear();
    this.peerTokens.clear();
    this.parkedCars.clear();
    this.pings.clear();
    this.rematchVotes.clear();
    this.lobbyReady.clear();
    this.hostName = '';
    this.hostSetup = null;
    this.sharedSetup = localStorage.getItem('slotcar.sharedSetup') !== 'off';
    this.remoteInputs.clear();
    this.loadMap(this.map);
    this.ui.toast(wasParty ? 'The party is over' : 'Left the multiplayer session');
    this.openMenu();
  }

  // ---------- Tracks from links ----------

  /** A `#track=` link: add the circuit to the library and select it. */
  private async openTrackLink(payload: string): Promise<void> {
    const map = await decodeTrackPayload(payload);
    try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignore */ }
    if (!map) { this.ui.toast('That track link is damaged or from a newer version', 'warn'); return; }
    try {
      const imported = this.store.import(JSON.stringify(map));
      this.loadMap(imported);
      this.ui.toast(`Added "${imported.name}" to your library`, 'good');
      this.refreshMenu();
    } catch (err) {
      this.ui.toast(`Could not add the track: ${(err as Error).message}`, 'warn');
    }
  }

  private async shareMap(map: MapDefinition): Promise<void> {
    const link = await encodeTrackLink(map);
    try {
      await navigator.clipboard.writeText(link);
      this.ui.toast(`Link to "${map.name}" copied — anyone who opens it gets the circuit`, 'good');
    } catch {
      window.prompt('Copy this link to share the circuit:', link);
    }
  }

  // ---------- UI actions ----------

  /** Change and persist the racer profile, and put it on the car at once:
   * the host/solo car directly, a guest's car via the host. */
  private updateProfile(change: Partial<PlayerProfile>): void {
    this.profile = sanitizeProfile({ ...this.profile, ...change });
    saveProfile(this.profile);
    if (this.role === 'guest') {
      this.p2p?.sendToHost({ type: 'profile', ...this.profile });
    } else {
      const car = this.race?.getCar(this.localId);
      if (car) {
        car.name = this.profile.name;
        car.colorIndex = this.profile.colorIndex;
        car.design = this.profile.design;
        car.setup = this.profile.setup;
      }
      if (this.role === 'host' && change.setup) this.shareSetup();
    }
    this.refreshMenu();
  }

  /** Host: the setup a guest's car runs — the host's when it is shared. */
  private peerSetup(peerId: number): CarSetup {
    return this.sharedSetup ? this.roomSetup() : this.peerProfiles.get(peerId)?.setup ?? DEFAULT_SETUP;
  }

  /** Host: give every guest car its setup and tell the guests the rule. */
  private shareSetup(): void {
    for (const [peerId, carId] of this.peerCars) {
      const car = this.race?.getCar(carId);
      if (car) car.setup = this.peerSetup(peerId);
    }
    if (this.sharedSetup) {
      for (const parked of this.parkedCars.values()) {
        const car = this.race?.getCar(parked.carId);
        if (car) car.setup = this.roomSetup();
      }
    }
    this.p2p?.send(null, { type: 'setup', setup: this.roomSetup(), shared: this.sharedSetup });
  }

  private updateSettings(next: GameSettings): void {
    this.settings = sanitizeSettings(next);
    saveSettings(this.settings);
    this.applySettings();
  }

  /** Esc / Start: open the menu over a race, or close it again to drive
   * on. Without a session the menu stays — there is nothing behind it. */
  private toggleMenu(): void {
    // The editor, a replay and open dialogs keep Esc for themselves.
    if (this.ui.editorOpen || this.replay || this.ui.hasModal || this.ui.isRotationLocked) return;
    if (!this.menuOpen) { this.openMenu(); return; }
    if (!this.hasDrivableSession()) return;
    this.menuOpen = false;
    this.ui.hideMenu();
  }

  private openMenu(): void {
    this.stopReplay();
    this.menuOpen = true;
    this.input.clear();
    this.ui.closeModal();
    this.ui.p2Hud.hide();
    this.ui.showMenu(this.menuData());
  }

  /** Host/solo: begin one of the classic single sessions. A manual start
   * always opts out of a running weekend and of a championship round. */
  private startSession(type: 'practice' | 'qualifying' | 'race', mode: Mode = 'race'): void {
    if (this.role === 'guest') {
      this.ui.toast('Only the host can control the session', 'warn');
      return;
    }
    this.setMode(mode);
    if (!this.race) return;
    this.testMap = null;
    this.championshipLive = false;
    if (this.race.weekendActive) this.race.cancelWeekend();
    this.race.startSession(type);
    this.afterSessionBegin();
  }

  /** Host/solo: begin the chained F1-style weekend (practice → qualifying → race). */
  private startWeekend(): void {
    if (this.role === 'guest') {
      this.ui.toast('Only the host can start the race weekend', 'warn');
      return;
    }
    this.setMode('race');
    if (!this.race) return;
    this.testMap = null;
    this.championshipLive = false;
    this.race.startWeekend();
    this.afterSessionBegin();
  }

  /** Shared post-begin bookkeeping for every session start. */
  private afterSessionBegin(): void {
    // A fresh session restarts event ids at 1; reset the sound cursor so its
    // first countdown and events are not swallowed by the previous session.
    this.lastEventId = 0;
    this.lastCountdownBeep = -1;
    this.lastLightsBeep = 0;
    this.wasSafetyActive = false;
    this.championshipScored = false;
    this.rematchVotes.clear();
    window.clearTimeout(this.rematchTimer);
    this.timeTrial.reset();
    this.replayRecorder.clear();
    this.stopReplay();
    this.sessionLive = true;
    this.menuOpen = false;
    this.ui.hideMenu();
    this.ui.closeModal();
    // Every new session asks the guests to ready up again.
    this.lobbyBlocked = { action: '', at: 0 };
    if (this.role === 'host' && this.lobbyReady.size > 0) {
      this.lobbyReady.clear();
      this.broadcastLobby();
    }
  }

  /** Run the next championship round on its circuit. */
  private startChampionshipRound(): void {
    if (!this.championship || this.role === 'guest') return;
    const id = currentRoundMap(this.championship);
    if (!id) { this.ui.toast('The championship is over', 'info'); return; }
    const map = BUILTIN_MAPS.find((m) => m.id === id) ?? this.store.get(id);
    if (!map) { this.ui.toast('This round\'s circuit is no longer in your library', 'warn'); return; }
    this.mode = 'race';
    this.loadMap(map);
    if (this.championship.roundFormat === 'weekend') this.startWeekend();
    else this.startSession('race');
    this.championshipLive = true;
    this.ui.toast(`${this.championship.name} — round ${this.championship.round + 1}: ${map.name}`, 'good');
  }

  /** READY in a gated weekend stage. The host records it directly; a guest
   * sends it to the host, who owns the weekend state. */
  private toggleReady(): void {
    if (!this.snapshot?.weekend.active) return;
    if (this.role === 'guest') {
      if (this.spectator) return;
      const youReady = this.snapshot.weekend.readyCarIds.includes(this.localId);
      this.p2p?.sendToHost({ type: 'ready', ready: !youReady });
      return;
    }
    const youReady = this.race?.readyCarIds.includes(this.localId) ?? false;
    // Split screen: one READY counts for both drivers on this screen.
    for (const id of this.localIds()) this.race?.setReady(id, !youReady);
    this.closeOverlayForLaunch();
  }

  /** A weekend gate can launch the next session from outside the frame loop
   * (a guest's READY arriving over the network, the host's own READY click).
   * If an overlay was open, the paused sim would never refresh the snapshot
   * that would have closed it — so close it here, at the source. */
  private closeOverlayForLaunch(): void {
    if (!this.menuOpen && this.ui.hasOverlay && this.race?.session.phase === 'countdown') {
      this.ui.closeModal();
    }
  }

  private findMap(id: string): MapDefinition | undefined {
    return BUILTIN_MAPS.find((m) => m.id === id) ?? this.store.get(id);
  }

  private async handleAction(action: string, payload?: any): Promise<any> {
    // Menu buttons cover the canvas, so a mouse/touch-only player would never
    // otherwise trigger the user gesture needed to start Web Audio.
    this.sound.unlock();
    switch (action) {
      case 'quick':
        if (!this.lobbyAllows(action)) return;
        this.startSession('race');
        return;
      case 'weekend':
        if (!this.lobbyAllows(action)) return;
        this.startWeekend();
        return;
      case 'lobby-ready': {
        if (this.role !== 'guest' || this.spectator || !this.carIdAssigned) return;
        const ready = !this.lobbyReady.has(this.localId);
        if (ready) this.lobbyReady.add(this.localId); else this.lobbyReady.delete(this.localId);
        this.p2p?.sendToHost({ type: 'lobby-ready', ready });
        this.refreshMenu();
        return;
      }
      case 'ready':
        this.toggleReady();
        return;
      case 'practice':
      case 'qualifying':
      case 'race':
        if (!this.lobbyAllows(action)) return;
        this.startSession(action, this.mode === 'timetrial' && action === 'practice' ? 'timetrial' : 'race');
        return;
      case 'skip':
        if (this.role !== 'guest') this.race?.skipSession();
        return;
      case 'safety':
        if (this.role === 'guest') { this.ui.toast('Only the host can deploy the safety car', 'warn'); return; }
        if (!this.safetyCarEnabled) { this.ui.toast('Enable the safety car in the menu first', 'warn'); return; }
        this.race?.triggerSafetyCar('Manual deployment');
        return;
      case 'camera':
        this.toggleCamera(0);
        return;
      case 'zoom-in':
        this.renderer.camera.zoomByScale(1.25);
        return;
      case 'zoom-out':
        this.renderer.camera.zoomByScale(0.8);
        return;
      case 'toggle-safety':
        if (this.role === 'guest') { this.ui.toast('The host decides on the safety car', 'warn'); return; }
        this.safetyCarEnabled = !this.safetyCarEnabled;
        localStorage.setItem('slotcar.safetycar', this.safetyCarEnabled ? 'on' : 'off');
        this.race?.setSafetyCarEnabled(this.safetyCarEnabled);
        this.refreshMenu();
        return;
      case 'sound':
        this.sound.unlock();
        this.sound.setEnabled(!this.sound.enabled);
        this.refreshMenu();
        return;
      case 'controls': {
        const k = this.settings.keys;
        this.ui.showControls(
          this.input.anyGamepad,
          `throttle ${keysLabel(k.throttle)}, brake ${keysLabel(k.brake)}, lane change ${keysLabel(k.lane)}, horn ${keysLabel(k.horn)}`,
        );
        return;
      }
      case 'settings':
        if (payload) this.updateSettings({ ...payload, tutorialDone: this.settings.tutorialDone });
        else showSettings(this.ui.modalApi, this.settings);
        return;
      case 'tutorial':
        showTutorial(this.ui.modalApi, this.settings.keys);
        return;
      case 'tutorial-done':
        this.updateSettings({ ...this.settings, tutorialDone: true });
        return;
      case 'set-race-length':
        this.updateSettings({ ...this.settings, raceLength: String(payload) });
        return;
      case 'set-race-mode':
        this.updateSettings({ ...this.settings, raceMode: payload === 'joker' ? 'joker' : 'classic' });
        return;
      case 'toggle-shared-setup':
        if (this.role === 'guest') return;
        this.sharedSetup = !this.sharedSetup;
        localStorage.setItem('slotcar.sharedSetup', this.sharedSetup ? 'on' : 'off');
        if (this.role === 'host') this.shareSetup();
        this.refreshMenu();
        return;
      case 'set-setup':
        if (this.role === 'guest' && this.sharedSetup) return;
        this.updateProfile({ setup: sanitizeSetup({ ...this.profile.setup, ...payload }) });
        return;
      case 'install':
        if (await promptInstall()) this.ui.toast('Installed — SlotCar Arena now opens like an app', 'good');
        this.refreshMenu();
        return;
      case 'laptimes':
        if (this.snapshot) this.ui.showLapTimes(this.snapshot.cars, this.localId);
        return;
      case 'set-difficulty':
        this.difficulty = String(payload) as Difficulty;
        this.aiDrivers.forEach((driver) => {
          // Recreate drivers so the new difficulty takes effect immediately.
          this.aiDrivers.set(driver.carId, new AIDriver(driver.carId, this.difficulty));
        });
        this.refreshMenu();
        return;
      case 'ai-minus':
      case 'ai-plus': {
        const delta = action === 'ai-plus' ? 1 : -1;
        this.aiCount = Math.max(0, Math.min(7, this.aiCount + delta));
        if (this.role !== 'guest') this.loadMap(this.map);
        this.refreshMenu();
        return;
      }
      case 'open-menu':
        this.openMenu();
        return;
      case 'host':
        this.setupNetwork('host');
        return;
      case 'party':
        this.startParty();
        return;
      case 'party-retry':
        void this.openPartyRoom();
        return;
      case 'party-copy':
        if (this.partyRoom) {
          try {
            await navigator.clipboard.writeText(this.partyRoom.link);
            this.ui.toast('Join link copied', 'good');
          } catch {
            window.prompt('Copy this link to join the party:', this.partyRoom.link);
          }
        }
        return;
      case 'bc-pin': {
        const id = Number(payload);
        // Clicking the pinned driver again hands the cameras back to the director.
        this.director.pinned = this.director.pinned === id ? null : id;
        return;
      }
      case 'bc-pin-pos': {
        const car = this.snapshot?.cars.find((c) => c.position === Number(payload));
        if (car) this.director.pinned = car.id;
        return;
      }
      case 'bc-auto':
        this.director.pinned = null;
        return;
      case 'join':
        this.spectatorJoin = false;
        this.setupNetwork('guest');
        return;
      case 'spectate':
        this.spectatorJoin = true;
        this.setupNetwork('guest');
        return;
      case 'leave-net':
        this.leaveNetwork();
        return;
      case 'rematch':
        if (this.role === 'guest') {
          this.p2p?.sendToHost({ type: 'rematch', want: true });
          this.ui.toast('Rematch vote sent to the host', 'good');
        }
        return;
      case 'set-name':
        this.updateProfile({ name: cleanName(payload) });
        return;
      case 'set-color':
        this.updateProfile({ colorIndex: Number(payload) });
        return;
      case 'set-design':
        this.updateProfile({ design: Number(payload) });
        return;
      case 'resume':
        // A guest closes the menu and drives on; the host runs the sessions.
        this.menuOpen = false;
        this.ui.hideMenu();
        return;
      case 'invite':
      case 'host-panel':
        // The host's room panel: invite more drivers at any time — the race
        // keeps running behind it, and a late joiner starts from the pits.
        if (this.role !== 'host') return;
        this.menuOpen = false;
        this.ui.hideMenu();
        this.ui.showNetwork('host', this.peerNameList(), P2P.useStun);
        return;

      // ----- Time trial -----
      case 'timetrial':
        if (this.role !== 'solo') { this.ui.toast('Time trial is a solo mode', 'warn'); return; }
        this.timeTrial.load(this.map.id, this.map.name);
        showTimeTrial(this.ui.modalApi, { mapName: this.map.name, best: this.timeTrial.best, rival: this.timeTrial.rival });
        return;
      case 'tt-start':
        this.split = false;
        this.input.split = false;
        this.startSession('practice', 'timetrial');
        return;
      case 'tt-export':
        if (this.timeTrial.best) downloadGhost(this.timeTrial.best);
        return;
      case 'tt-import': {
        const ghost = await readGhostFile(payload as File);
        if (!ghost) { this.ui.toast('That is not a ghost file', 'warn'); return; }
        if (ghost.mapId !== this.map.id) {
          this.ui.toast(`That ghost was set on "${ghost.mapName}" — select that circuit first`, 'warn');
          return;
        }
        saveRivalGhost(ghost);
        this.ui.toast(`Rival ghost: ${ghost.driver}, ${ghost.lapTime.toFixed(3)} s`, 'good');
        return this.handleAction('timetrial');
      }
      case 'tt-clear-rival':
        saveRivalGhost(null, this.map.id);
        return this.handleAction('timetrial');

      // ----- Championship -----
      case 'championship':
        showChampionship(
          this.ui.modalApi, this.championship,
          [...BUILTIN_MAPS, ...this.store.list()].map((m) => ({ id: m.id, name: m.name })),
          this.role !== 'guest',
        );
        return;
      case 'champ-create': {
        const p = payload as { name: string; rounds: string[]; format: 'race' | 'weekend' };
        this.championship = createChampionship(p.name, p.rounds, p.format);
        saveChampionship(this.championship);
        this.startChampionshipRound();
        return;
      }
      case 'champ-start':
        if (!this.lobbyAllows(action)) return;
        this.startChampionshipRound();
        return;
      case 'champ-abandon':
        this.championship = null;
        this.championshipLive = false;
        saveChampionship(null);
        this.ui.closeModal();
        this.refreshMenu();
        return;

      // ----- Replay -----
      case 'replay':
        this.startReplay();
        return;
      case 'replay-exit':
        this.stopReplay();
        return;
      case 'replay-pause':
        if (this.replay) {
          if (this.replay.done) { this.replay.seek(this.replay.start); this.replay.paused = false; } else this.replay.paused = !this.replay.paused;
        }
        return;
      case 'replay-restart':
        this.replay?.seek(this.replay.start);
        return;
      case 'replay-speed':
        if (this.replay) {
          const speeds = [1, 0.5, 0.25, 2];
          this.replay.speed = speeds[(speeds.indexOf(this.replay.speed) + 1) % speeds.length];
        }
        return;
      case 'replay-seek':
        if (this.replay) this.replay.seek(this.replay.start + (this.replay.end - this.replay.start) * Number(payload));
        return;
      case 'replay-camera':
        this.toggleCamera(0);
        return;

      // ----- Circuits -----
      case 'select-map': {
        const map = this.findMap(String(payload));
        if (!map) return;
        if (this.role === 'guest') { this.ui.toast('The host chooses the circuit', 'warn'); return; }
        this.testMap = null;
        this.loadMap(map);
        this.ui.closeModal();
        this.refreshMenu();
        return;
      }
      case 'share-map': {
        const map = this.findMap(String(payload));
        if (map) await this.shareMap(map);
        return;
      }
      case 'save-host-track':
        try {
          this.store.save(this.map);
          this.ui.toast(`Saved "${this.map.name}" to your library`, 'good');
        } catch (err) { this.ui.toast((err as Error).message, 'warn'); }
        this.refreshMenu();
        return;
      case 'open-editor':
      case 'editor':
        this.testMap = null;
        this.ui.showEditor(undefined);
        return;
      case 'edit-map': {
        const map = this.store.get(String(payload));
        this.testMap = null;
        if (map) this.ui.showEditor(map);
        return;
      }
      case 'edit-track':
        // Back into the editor from a test drive — the draft comes back
        // exactly as it was raced, points and all.
        if (this.testMap) this.ui.showEditor(this.testMap);
        return;
      case 'save-map':
        try {
          this.store.save(payload as MapDefinition);
          this.ui.toast(`Saved "${(payload as MapDefinition).name}"`, 'good');
        } catch (err) { this.ui.toast((err as Error).message, 'warn'); }
        return;
      case 'test-map': {
        const map = payload as MapDefinition;
        if (this.role === 'guest') { this.ui.toast('The host chooses the circuit', 'warn'); return; }
        this.mode = 'race';
        this.loadMap(map);
        this.startSession('practice');
        // Kept after the session start (which clears any earlier test) so
        // the HUD can offer the way back into the editor.
        this.testMap = map;
        return;
      }
      case 'export-map': {
        const map = this.findMap(String(payload));
        if (map) downloadMap(map);
        return;
      }
      case 'export-map-object':
        downloadMap(payload as MapDefinition);
        return;
      case 'delete-map':
        this.store.remove(String(payload));
        this.ui.closeModal();
        this.refreshMenu();
        return;
      case 'import-map-file':
        try {
          const file = payload as File;
          const result = await readMapFile(file);
          if (!result.ok || !result.map) throw new Error(result.errors.join('; '));
          const imported = this.store.import(JSON.stringify(result.map));
          this.ui.closeModal();
          this.ui.toast(`Imported "${imported.name}"`, 'good');
          this.refreshMenu();
        } catch (err) { this.ui.toast(`Import failed: ${(err as Error).message}`, 'warn'); }
        return;
      case 'library':
        this.ui.showLibrary(BUILTIN_MAPS, this.store.list());
        return;
      case 'set-stun':
        P2P.useStun = !!payload;
        return;
      case 'host-room': {
        if (!this.p2p) return null;
        const code = await this.p2p.hostRoom();
        return { code, link: roomLink(code, location.origin + location.pathname) };
      }
      case 'guest-join-room':
        await this.p2p?.joinRoom(String(payload));
        return;
      case 'host-invite': {
        const code = await this.p2p?.createInvite() ?? '';
        return code ? codeToLink(code) : '';
      }
      case 'host-accept':
        await this.p2p?.acceptAnswer(String(payload));
        return;
      case 'guest-answer': {
        const code = await this.p2p?.answerInvite(String(payload)) ?? '';
        return code ? codeToLink(code) : '';
      }
      default:
        console.warn('Unknown UI action', action);
    }
  }
}
