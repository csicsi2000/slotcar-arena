import { BUILTIN_MAPS } from '../track/builtinMaps';
import { bestMedal, loadMedalBook } from '../game/Medals';
import { progressEvents } from '../game/ProgressEvents';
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
import { codeToLink, inviteCodeFromLocation, P2P, roomCodeFromLocation } from '../net/P2P';
import { NetSession, type NetHost, type NetRole } from '../net/NetSession';
import type { Roster } from '../net/Roster';
import { roomLink } from '../net/signalling';
import { planMigration, REJOIN_DELAY_MS, REJOIN_WINDOW_MS } from '../net/HostMigration';
import { SnapshotBuffer } from '../net/SnapshotBuffer';
import { OwnCarPredictor } from '../net/OwnCarPredictor';
import { PerfOverlay } from '../ui/PerfOverlay';
import { UI, type HUDData, type MenuData, type ResultsExtra } from '../ui/UI';
import { copyOfMap } from '../ui/MapEditor';
import {
  championshipTableHtml, refreshTimeTrialMedals, showChampionship, showSettings, showTimeTrial, showTutorial,
} from '../ui/Panels';
import { ProgressController } from '../game/ProgressController';
import type { GhostTarget } from '../game/TimeTrial';
import { AIDriver } from '../game/AIDriver';
import { PitQte, pitQteSeed, qteLagWindow, QTE_NONE, seededRandom } from '../game/PitQte';
import { NetOverlay } from '../ui/NetOverlay';
import { pursuitHudData } from '../ui/PursuitHud';
import { BackgroundTicker } from './BackgroundTicker';
import { hornLevel, SoundManager } from '../audio/SoundManager';
import { cleanName, loadProfile, sanitizeProfile, saveProfile, type PlayerProfile } from './Profile';
import { InputController } from './Input';
import { RaceSense } from './RaceSense';
import { keysLabel, loadSettings, sanitizeDeslotPenalty, sanitizeSettings, saveSettings, type GameSettings } from './Settings';
import {
  createChampionship, currentRoundMap, driverKey, isFinished, loadChampionship, recordRound,
  saveChampionship, type ChampionshipState,
} from '../game/Championship';
import { downloadGhost, ghostIsCurrent, readGhostFile, saveRivalGhost } from '../game/Ghost';
import { TimeTrial } from '../game/TimeTrial';
import { formatPhotoGap, photoFinish, ReplayPlayer, ReplayRecorder } from '../game/Replay';
import { applyUpdate, canInstall, INSTALLABLE_EVENT, promptInstall, UPDATE_EVENT, updateReady } from '../pwa';
import {
  BroadcastDirector, BroadcastFeed, RaceTiming, standingsGaps, type BroadcastMoment, type BroadcastShot,
} from '../game/Broadcast';
import { SocialController, type SocialEnv } from '../game/Social';
import { SocialHud } from '../ui/SocialHud';
import { drsZoneAt, PUSH, PushToPassTracker, type PushToPassHooks } from '../game/PushToPass';
import { pushHudInfo } from '../ui/PushToPassHud';
import { PUSH_TO_PASS_OPTIONS } from './types';
import { championshipEndEvent, hornOf, Progression } from '../game/Progression';
import type { VoteTally } from '../game/Awards';
import type { HornId } from './Cosmetics';
import { PursuitWatcher } from '../game/Pursuit';

/** Party mode: at most one highlight replay this often (session seconds). */
const HIGHLIGHT_GAP = 25;

const AI_BASE = 100;
/** The most guest drivers one room takes (spectators are not counted). */
const MAX_GUESTS = 11;
/** Player 2's car in split screen. */
const P2_ID = 50;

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
  /** The multiplayer session: transport, protocol and the room roster. */
  private net = new NetSession(this.netHost());
  private mode: Mode = 'race';
  /** Two local drivers share the screen (solo only). */
  private split = false;
  /** Name, paint, body and setup, remembered in local storage between visits. */
  private profile: PlayerProfile = loadProfile();
  /** Achievements, cosmetic unlocks, post-race awards and the result card. */
  private progress = new Progression();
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

  /** Host: the last start the lobby held back — pressing it again soon after starts anyway. */
  private lobbyBlocked = { action: '', at: 0 };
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
  /** Guest: joined only to watch. */
  private spectator = false;
  /** Pit-crew quick-time events of the local drivers (player 1, player 2). */
  private pitQtes = [new PitQte(), new PitQte()];
  private qteLaneWasHeld = [false, false];
  /** Host/solo: a local grade waiting for the next simulation step. */
  private pendingQte = [QTE_NONE, QTE_NONE];
  /** The seed each local dial was built with (one per pit stop). */
  private qteSeeds = [-1, -1];
  /** Guest: the latest dial press [sequence, dial clock ms], resent with
   * every input until the host has surely seen it; the host dedupes by
   * sequence number and grades the press on its own mirror of the dial. */
  private qteSeq = Math.floor(Math.random() * 1e6);
  private qtePress: [number, number] | null = null;
  /** Host: a mirror of every guest's pit-crew dial, graded here. */
  private hostQtes = new Map<number, { seed: number; qte: PitQte }>();
  /** Drives a hidden host tab's simulation (rAF stops in the background). */
  private ticker = new BackgroundTicker(() => this.tick(performance.now(), false));
  private netOverlay!: NetOverlay;
  /** F3: frame rate, draw calls and the quality in force. */
  private perfOverlay: PerfOverlay;
  private lastOverlayAt = 0;
  /** A frozen solo scene has been drawn once; skip redrawing it. */
  private pausedRendered = false;
  /** Host: optional PIN for the room. */
  private roomPin = localStorage.getItem('slotcar.roomPin') ?? '';
  /** After a host migration: the PIN the old room used, so the drivers who
   * rejoin with it are let in (null: use our own `roomPin`). */
  private inheritedPin: string | null = null;
  /** Guest: the room and last snapshot of a host that left, kept for a
   * manual re-host once the automatic migration has given up. */
  private lostRoom: { code: string | null; snap: RaceSnapshot } | null = null;
  /** Host migration in progress (guest promoted, or waiting for one). */
  private migrating = false;
  private aiDrivers = new Map<number, AIDriver>();
  private aiCount = 2;
  private safetyCarEnabled = localStorage.getItem('slotcar.safetycar') === 'on';
  private difficulty: Difficulty = 'medium';
  private sound = new SoundManager();
  /** Passing cars, track joints, crowd and vibration. */
  private sense: RaceSense;
  private markedPhase = '';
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
  /** Medals, the lift-off coach and the progress hooks (see ProgressEvents). */
  private medalProgress = new ProgressController({
    toast: (text, kind) => this.ui.toast(text, kind),
    medal: (medal, lap, next) => {
      this.ui.medalBanner.show(medal, lap, next);
      this.sound.play('finish');
    },
    coach: (report) => this.ui.coach.show(report),
    hideCoach: () => this.ui?.coach.hide(),
    medalsReady: () => refreshTimeTrialMedals(this.medalProgress.medalInfo(this.timeTrial)),
  });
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
  /** Live timing behind the gaps in the HUD standings. */
  private standingsTiming = new RaceTiming();
  private feed = new BroadcastFeed();
  private director = new BroadcastDirector();
  /** Pursuit hooks for integrators (achievements, awards): set
   * `pursuitEvents.hooks.caught` / `.won`. Fed from every snapshot, so they
   * fire on the host, on guests and on the party screen alike. */
  readonly pursuitEvents = new PursuitWatcher();
  /** Bumped on every camera cut the renderer must make (director cuts, replays). */
  private bcCut = 0;
  private lastDirectorCut = -1;
  /** A highlight replay on the big screen, and the one waiting to roll. */
  private bcReplay: { player: ReplayPlayer; focus: number; other: number | null; label: string } | null = null;
  private bcPending: { focus: number; other: number | null; label: string; at: number; fireAt: number } | null = null;
  private lastHighlight = -Infinity;
  /** Predictions, reactions, head-to-head records and the Driver of the Day
   * vote. `social.onDotdResult(listener)` hands out the vote's winner. */
  readonly social: SocialController;

  /** Push-to-pass events (boost/DRS used, overtakes while pushing), read
   * from the snapshots so they work on hosts, guests and party screens. */
  private pushTracker = new PushToPassTracker();

  /** Hooks for integrators (achievements): `onUse` fires when a car starts
   * a boost or opens its DRS, `onOvertake` when it completes a pass while
   * pushing. Compare `carId` with `localCarId` for the local driver. */
  get pushToPassHooks(): PushToPassHooks { return this.pushTracker.hooks; }

  /** The local driver's car id (0 for the host, assigned for a guest). */
  get localCarId(): number { return this.localId; }

  /** Solo, hosting or a guest: the network session decides. */
  private get role(): NetRole { return this.net.role; }
  /** The room's peers, cars, READY state and inputs. */
  private get roster(): Roster { return this.net.roster; }

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.renderer = new GameRenderer(canvas, this.settings.graphics);
    this.ui = new UI(uiRoot, (action, payload) => this.handleAction(action, payload));
    const socialHud = new SocialHud(uiRoot);
    this.social = new SocialController(this.socialEnv(), socialHud);
    socialHud.onAction = (action) => this.social.handleAction(action);
    this.input = new InputController({
      canvas,
      screen: () => ({
        throttle: this.ui.throttleValue, lane: this.ui.laneChangeHeld, horn: this.ui.hornHeld, boost: this.ui.boostHeld,
      }),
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
    this.sense = new RaceSense(this.sound, this.input);
    this.track = new TrackModel(this.map);
    // Before the first build, so the scene is not built twice.
    this.renderer.setSetting(this.settings.scenery);
    this.renderer.loadTrack(this.track);
    this.ui.broadcast.setTrack(this.track);
    this.applySettings();
    // A locked cosmetic (progress reset, a profile from elsewhere) falls back.
    if (this.profile.cosmetics) this.profile.cosmetics = this.progress.allowed(this.profile.cosmetics);
    this.progress.awards.onChange(() => this.progress.refreshResultsAwards(this.snapshot, this.localId));
    this.wireProgressHooks();
    this.createAuthority();
    window.addEventListener('resize', () => {
      if (this.settings.uiScale > 1) this.applyAccessibility();
      this.renderer.resize();
      this.pausedRendered = false;
    });
    this.perfOverlay = new PerfOverlay(uiRoot);
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'F3') return;
      event.preventDefault();
      this.perfOverlay.toggle();
    });
    this.netOverlay = new NetOverlay(uiRoot, {
      retry: () => this.net.retryHost(),
      exit: () => { this.netOverlay.setNotice(null); this.leaveNetwork(); },
      rehost: () => void this.rehostAfterLoss(),
    });
    // Closing the tab tears the data channels down cleanly, so the others
    // see the driver leave at once instead of after a long ICE timeout,
    // and a host's room code is released on the PeerJS server. A page that
    // goes into the back/forward cache is *not* closing: keep the session
    // and pick it back up on pageshow.
    window.addEventListener('pagehide', (event) => {
      if (!event.persisted) this.net.closeTransport();
    });
    window.addEventListener('pageshow', (event) => {
      if (event.persisted) this.net.resumeAfterBfcache();
    });
    // A hidden host tab gets no animation frames: keep the room's race
    // running from a worker tick instead of freezing it for everyone.
    document.addEventListener('visibilitychange', () => this.onVisibility());
    window.addEventListener(INSTALLABLE_EVENT, () => this.refreshMenu());
    window.addEventListener(UPDATE_EVENT, () => {
      this.refreshMenu();
      this.ui.toast('A new version is ready — Update in the menu', 'info');
    });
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
    if (import.meta.env.DEV) {
      (window as any).__game = this;
      // Silent while developing: the dev server starts muted (the menu's
      // sound toggle still works). Open with `?sound` to start with audio.
      if (!new URLSearchParams(location.search).has('sound')) this.sound.setEnabled(false);
    }
    requestAnimationFrame(this.frame);
  }

  // ---------- Setup ----------

  private applySettings(): void {
    this.sound.setLevels(this.settings.sound);
    this.renderer.setQuality(this.settings.graphics);
    this.renderer.setSetting(this.settings.scenery);
    this.ui.setScreenControls(this.settings.screenControls);
    this.applyAccessibility();
    this.ui.setThrottleMode(this.settings.throttleMode);
    this.applyRaceLength();
  }

  private reducedMotionQuery = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  private motionListening = false;
  private reducedMotion = false;
  /** Set when our own car has just left its slot (solo play only). */
  private ownWasOff = false;

  /** Motion, interface size and car markers (see Settings). */
  private applyAccessibility(): void {
    const root = document.documentElement;
    const { reduceMotion, uiScale, contrastMarkers } = this.settings;
    const reduce = reduceMotion === 'on' || (reduceMotion === 'auto' && !!this.reducedMotionQuery?.matches);
    root.classList.toggle('reduce-motion', reduce);
    this.reducedMotion = reduce;
    this.renderer.setMotion(!reduce);
    // A bigger interface only as far as the screen still fits the HUD
    // laid out side by side (desktop ~1024 x 680 logical px, phones ~340
    // wide); smaller sizes always apply.
    const mobile = root.classList.contains('mobile-ui');
    const fit = Math.min(window.innerWidth / (mobile ? 340 : 1024), mobile ? Infinity : window.innerHeight / 680);
    const scale = uiScale > 1 ? Math.max(1, Math.min(uiScale, Math.floor(fit * 100) / 100)) : uiScale;
    root.style.setProperty('--ui-scale', String(scale));
    root.classList.toggle('ui-scaled', scale !== 1);
    root.classList.toggle('hi-contrast', contrastMarkers);
    this.renderer.setContrastMarkers(contrastMarkers);
    if (!this.motionListening && this.reducedMotionQuery) {
      // 'auto' follows the system setting live.
      this.motionListening = true;
      this.reducedMotionQuery.addEventListener?.('change', () => this.applyAccessibility());
    }
  }

  /** Race length and format for the authority. A championship round runs
   * as a pursuit exactly when its season chose pursuit rounds — never just
   * because the menu happens to be set to pursuit. */
  private applyRaceLength(championshipRound = this.championshipLive): void {
    const length = RACE_LENGTH_OPTIONS.find((o) => o.id === this.settings.raceLength) ?? RACE_LENGTH_OPTIONS[2];
    if (this.race) {
      this.race.raceLength = { ...length.length };
      this.race.pursuitMode = championshipRound
        ? !!this.championship?.pursuit
        : this.settings.raceMode === 'pursuit';
      this.race.jokerMode = this.settings.raceMode === 'joker' && !this.race.pursuitMode;
      this.race.pushToPass = this.settings.pushToPass;
      this.race.rearKnockOff = this.settings.rearKnockOff;
      this.race.deslotPenalty = this.settings.deslotPenalty;
    }
  }

  private createAuthority(): void {
    this.race = new RaceManager(this.track);
    this.race.setSafetyCarEnabled(this.safetyCarEnabled);
    this.race.timeTrial = this.mode === 'timetrial';
    this.applyRaceLength();
    // Each robot reacts to lights out at its own difficulty's pace.
    this.race.robotReaction = (id) => this.aiDrivers.get(id)?.launchDelay();
    this.race.robotLevel = (id) => this.aiDrivers.get(id)?.difficulty;
    // A party host watches from the big screen: it has no car of its own.
    if (!this.party) {
      this.race.addCar(0, this.profile.name, this.profile.colorIndex, false, this.profile.design, this.profile.setup, this.profile.cosmetics);
    }
    if (this.split && this.role === 'solo' && this.mode === 'race') {
      this.race.addCar(P2_ID, 'Player 2', (this.profile.colorIndex + 3) % CAR_COLORS.length, false, undefined, DEFAULT_SETUP);
    }
    for (const [peerId, carId] of this.roster.peerCars) {
      const peer = this.roster.profiles.get(peerId);
      this.race.addCar(
        carId, peer?.name ?? `Player ${carId}`, peer?.colorIndex ?? carId % CAR_COLORS.length,
        false, peer?.design, this.peerSetup(peerId), peer?.cosmetics,
      );
    }
    this.roster.resetCarIds();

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
    this.timeTrial.load(map.id, map.name, this.track.length);
    this.medalProgress.loadCircuit(map, this.timeTrial, this.mode === 'timetrial');
    this.replayRecorder.clear();
    this.net.sendMap(map);
  }

  /** Switch between racing and time trial; rebuilds the grid when it changes. */
  private setMode(mode: Mode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (this.role !== 'guest') this.loadMap(this.map);
  }

  private peerNameList(): string[] {
    return this.roster.nameList();
  }

  private menuData(): MenuData {
    return {
      maps: BUILTIN_MAPS,
      customMaps: this.store.list(),
      activeMapId: this.map.id,
      playerName: this.profile.name,
      colorIndex: this.profile.colorIndex,
      design: this.profile.design,
      cosmetics: this.profile.cosmetics,
      cosmeticsHtml: this.progress.pickerHtml(this.profile.cosmetics),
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
      pushToPass: this.settings.pushToPass,
      rearKnockOff: this.settings.rearKnockOff,
      deslotPenalty: this.settings.deslotPenalty,
      splitScreen: this.split,
      canInstall: canInstall(),
      updateReady: updateReady(),
      canSaveTrack: this.role === 'guest' && !this.map.id.startsWith('builtin_') && !this.store.get(this.map.id),
      canEditTrack: this.role !== 'guest' && !this.testMap && !!this.store.get(this.map.id),
      canCopyTrack: this.role !== 'guest' && !this.testMap && this.map.id.startsWith('builtin_'),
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
          spectators: [...this.roster.spectators.values()],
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
      ready: this.role === 'guest' && !this.spectator ? this.roster.lobbyReady.has(this.localId) : undefined,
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
          ready: this.roster.lobbyReady.has(car.id),
        });
      }
    } else {
      for (const [peerId, carId] of this.roster.peerCars) {
        const peer = this.roster.profiles.get(peerId);
        players.push({
          name: peer?.name ?? `Player ${carId}`, carId,
          colorIndex: peer?.colorIndex ?? carId % CAR_COLORS.length, isLocal: false, isHost: false,
          ready: this.roster.lobbyReady.has(carId),
        });
      }
    }
    return players;
  }

  /** Online lobby state for the menu: null offline or for a spectator. */
  private lobbyInfo(): MenuData['lobby'] {
    if (this.role === 'solo' || this.spectator) return null;
    const guests = this.role === 'host'
      ? [...this.roster.peerCars.values()]
      : (this.snapshot?.cars ?? []).map((c) => c.id).filter((id) => id !== 0 && id < AI_BASE);
    if (this.role === 'guest' && !guests.includes(this.localId) && this.carIdAssigned) guests.push(this.localId);
    return {
      youReady: this.role === 'guest' && this.roster.lobbyReady.has(this.localId),
      readyCount: guests.filter((id) => this.roster.lobbyReady.has(id)).length,
      guests: guests.length,
    };
  }

  /** Host: a session start waits until every guest has pressed READY in the
   * menu. Pressing the same start again within a few seconds overrides the
   * wait, so a guest who walked away cannot hold the room forever. */
  private lobbyAllows(action: string): boolean {
    if (this.role !== 'host') return true;
    if (this.party && this.roster.peerCars.size === 0 && this.aiCount === 0) {
      this.ui.toast('Nobody on the grid yet: scan the QR code to join, or add AI drivers', 'warn');
      return false;
    }
    const names = this.roster.notReadyNames();
    if (names.length === 0) return true;
    const now = performance.now();
    if (this.lobbyBlocked.action === action && now - this.lobbyBlocked.at < 6000) return true;
    this.lobbyBlocked = { action, at: now };
    this.ui.toast(`Waiting for ${names.join(', ')} to press READY — press again to start anyway`, 'warn');
    this.net.broadcastLobby(true);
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
    // While the background ticker drives a hidden host tab, this callback
    // only keeps the chain alive for when the tab comes back.
    if (!this.ticker.running) this.tick(now, true);
    requestAnimationFrame(this.frame);
  };

  /** Host: tab hidden → simulate from the worker tick; visible → rAF. */
  private onVisibility(): void {
    this.pausedRendered = false;
    if (document.hidden && this.role === 'host') {
      this.ticker.start();
      if (this.ticker.degraded) this.net.notice('The host switched away — the race may stutter until they are back', 'warn');
    } else {
      this.ticker.stop();
      this.lastFrame = performance.now();
    }
  }

  /** One frame: simulation, networking and (when `draw`) rendering. */
  private tick(now: number, draw: boolean): void {
    const real = Math.min(0.05, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    // Only a solo game ever holds a crash for a moment: anywhere else other
    // people's races run on the same clock.
    const dt = this.role === 'solo' ? this.sense.scale(real) : real;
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
      if (this.role === 'host') this.expireParkedCars();
      const inputs = this.collectInputs(dt, active);
      this.race.update(dt, inputs);
      for (const input of inputs.values()) {
        input.pitToggle = false;
        input.pitQte = QTE_NONE;
      }
      this.snapshot = this.race.snapshot();
      this.holdCrash(this.snapshot);
      this.net.publishSnapshot(this.snapshot, now);
      this.playSessionSounds(this.snapshot);
    }

    // Structured race events: achievements for the local driver, awards.
    this.progress.observe(this.snapshot, this.trackedCarId(), active && this.input.input(0).horn);

    // Guests always stream their input — a released, all-zero input while a
    // menu is open — so the host never keeps a stale throttle held down.
    if (!this.spectator) {
      this.net.streamInput(now, () => ({
        input: active ? this.localInput() : emptyInput(),
        press: this.qtePress ?? undefined,
      }));
    }
    this.social.update(this.snapshot, now);
    if (now - this.lastOverlayAt > 250) {
      this.lastOverlayAt = now;
      this.updateNetOverlay();
    }
    this.trackPushToPass();
    // A hidden tab only simulates; nothing on screen to draw.
    if (!draw) return;
    this.renderer.setDrsMarkers(this.snapshot?.session.pushToPass === 'drs');

    if (this.replay) {
      this.renderReplay(dt);
      return;
    }

    // The party host's screen is a TV broadcast of the race.
    if (this.party && this.snapshot) {
      this.renderBroadcast(dt);
      this.returnToMenuWhenIdle();
      return;
    }

    // A paused solo game (menu, editor) is a still picture: draw it once,
    // not sixty times a second behind the overlay.
    const frozen = !simulate && this.role === 'solo';
    const skipDraw = frozen && this.pausedRendered;
    this.pausedRendered = frozen;

    const local = this.snapshot ? this.localCar(this.snapshot) : undefined;
    // The guest's own car is predicted locally from live input at full frame
    // rate, so it answers the controller immediately like the host player's
    // car instead of a delayed remote one. Every arrival reconciles it back
    // toward the host's authoritative state.
    // Guests render from the interpolation buffer on a clock that trails
    // the host's simulation time, so cars glide between arrivals instead
    // of stepping at them — and immune to arrival jitter, because every
    // segment spans exactly the host time it covers. HUD and sounds still
    // use the newest snapshot.
    const view = this.role === 'guest' && this.snapshot ? this.netBuffer.sample(dt, this.track) : null;
    // The prediction keeps clear of the other cars exactly where they are
    // drawn, so the guest's car never sinks into the one it is following.
    const predicted = active && this.role === 'guest' && this.carIdAssigned && !this.spectator && this.snapshot
      ? this.predictor.update(
        dt, this.localInput(), this.snapshot, this.track, now, view?.cars ?? this.snapshot.cars, this.net.inputSeq + 1,
      )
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
    this.sound.push(active && driven ? driven.push ?? null : null);
    this.updateHorns(active, driven);
    if (active && driven && this.snapshot) this.sense.update(real, driven, view?.cars ?? this.snapshot.cars, this.track);
    else this.sense.silence(real);
    if (active && this.snapshot && this.localIds().length > 1) {
      this.sense.secondDriver(this.snapshot.cars.find((c) => c.id === P2_ID));
    }

    if (this.snapshot) {
      if (this.role === 'guest') this.playSessionSounds(this.snapshot);
      this.checkResults(this.snapshot);
      this.updateHUD(this.snapshot, driven);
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
      if (!skipDraw) this.renderer.update(dt, cars, this.focusIds(), this.cameraModes, safety, startLights);
    } else if (!skipDraw) {
      this.renderer.update(dt, [], this.focusIds(), this.cameraModes);
    }
    if (!skipDraw) {
      this.renderer.render();
      this.updatePerfOverlay(now);
    }
    this.returnToMenuWhenIdle();
  }

  /** Hold the picture for a blink when the solo driver's car flies off. */
  private holdCrash(snap: RaceSnapshot): void {
    const off = !!this.localCar(snap)?.deslotted;
    if (off && !this.ownWasOff && this.role === 'solo' && !this.reducedMotion && !this.party
      && this.localIds().length === 1) this.sense.hitStop();
    this.ownWasOff = off;
  }

  /** Feed the push-to-pass hooks from the newest snapshot. */
  private trackPushToPass(): void {
    const snap = this.snapshot;
    if (!snap || !snap.session.pushToPass || snap.session.phase !== 'running') return;
    this.pushTracker.update(snap.cars, snap.session.clock);
  }

  private updatePerfOverlay(now: number): void {
    this.perfOverlay.frame(now, () => ({ ...this.renderer.stats, ...this.renderer.qualityInfo }));
  }

  private updateNetOverlay(): void {
    if (this.role === 'solo') { this.netOverlay.update(null, null, null, false); return; }
    const own = this.snapshot?.cars.find((c) => c.id === this.localId);
    this.netOverlay.update(
      this.net.stats(),
      this.role === 'guest' ? this.netBuffer.currentDelay : null,
      own?.ping ?? null,
      this.settings.netOverlay !== false && !this.party,
    );
  }

  /** The local car's safety-car role and tyre temperature, as the host has them. */
  private safetyHud(snap: RaceSnapshot): Pick<HUDData, 'scRole' | 'scPlace' | 'tyreTemp'> {
    const own = snap.cars.find((c) => c.id === this.localId);
    if (!own) return {};
    return {
      ...(own.scRole ? { scRole: own.scRole, scPlace: own.scPlace } : {}),
      ...(own.tyreTemp !== undefined ? { tyreTemp: own.tyreTemp } : {}),
    };
  }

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
    if (!active || !this.snapshot) { this.sound.hornMix({}); return; }
    const here = listener ? this.track.pointAt(listener.s, listener.lateral) : null;
    // Each horn sound at the loudest any car is sounding it.
    const levels: Partial<Record<HornId, number>> = {};
    const own = this.snapshot.cars.find((c) => c.id === this.localId);
    if (active && this.input.input(0).horn) levels[own ? hornOf(own) : this.profile.cosmetics?.horn ?? 'classic'] = 1;
    for (const car of this.snapshot.cars) {
      if (!car.horn || car.id === this.localId) continue;
      const at = car.deslotted ? car.world : this.track.pointAt(car.s, car.lateral);
      const distance = here ? Math.hypot(at.x - here.x, at.z - here.z) : Infinity;
      const id = hornOf(car);
      levels[id] = Math.max(levels[id] ?? 0, hornLevel(car.id === P2_ID, distance));
    }
    this.sound.hornMix(levels);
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
      // Each stop's dial is built from a seed both ends of a link can
      // derive, so the host's mirror shows exactly the dial drawn here.
      if (inBox && car) {
        const seed = pitQteSeed(car.id, car.lap);
        if (seed !== this.qteSeeds[i] || !this.pitQtes[i].isActive) {
          if (seed !== this.qteSeeds[i]) this.pitQtes[i] = new PitQte(seededRandom(seed));
          this.qteSeeds[i] = seed;
        }
      }
      const clock = this.pitQtes[i].clock;
      const grade = this.pitQtes[i].update(dt, inBox, inBox && press);
      if (grade !== QTE_NONE) {
        if (this.role === 'guest') {
          // Only *when* we pressed travels: the host grades it.
          this.qteSeq++;
          this.qtePress = [this.qteSeq, Math.round(clock * 1000)];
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
    this.ui.setDriverFeedback(input.throttle, input.laneChangeHeld, input.horn, !!input.boost);
    return input;
  }

  /**
   * Host: a dropped driver's car is held for two minutes so they can
   * reconnect. Once the grace runs out it would sit on the racing line as a
   * permanent obstacle, so hand it to an AI driver for the rest of the
   * session (a returning guest then gets a fresh car instead).
   */
  private expireParkedCars(): void {
    for (const carId of this.roster.expireParked()) {
      const car = this.race?.getCar(carId);
      if (!car || this.aiDrivers.has(carId)) continue;
      car.robot = true;
      this.aiDrivers.set(carId, new AIDriver(carId, this.difficulty));
      this.ui.toast(`${car.name} did not reconnect — the AI is driving that car`, 'info');
    }
  }

  /**
   * Host: run a mirror of every guest's pit-crew dial and grade their
   * presses here. A guest only reports when it pressed; a press stamped
   * outside the lag window, during the pause after a press, or when the car
   * is not standing in its box is ignored.
   */
  private gradeGuestPitCrews(dt: number): void {
    if (!this.race) return;
    for (const carId of this.roster.peerCars.values()) {
      const car = this.race.getCar(carId);
      if (!car) continue;
      const inBox = car.pitTimer > 0 && !car.deslotted;
      const seed = pitQteSeed(carId, car.lap);
      let mirror = this.hostQtes.get(carId);
      if (inBox && (!mirror || mirror.seed !== seed)) {
        mirror = { seed, qte: new PitQte(seededRandom(seed)) };
        this.hostQtes.set(carId, mirror);
      }
      mirror?.qte.update(dt, inBox, false);
      const press = this.roster.takePress(carId);
      if (press === undefined || !inBox || !mirror) continue;
      const grade = mirror.qte.pressAt(press, qteLagWindow(this.roster.pings.get(carId)));
      if (grade !== QTE_NONE) this.roster.remoteInput(carId).pitQte = grade;
    }
  }

  private collectInputs(dt: number, localActive = true): Map<number, CarInput> {
    // A backgrounded guest stops streaming while the host keeps simulating.
    // Release its controls after half a second instead of pinning the last
    // throttle down for the rest of the race.
    if (this.role === 'host') this.roster.decayStaleInputs(performance.now());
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
    for (const [id, input] of this.roster.remoteInputs) inputs.set(id, input);
    if (this.role === 'host') this.gradeGuestPitCrews(dt);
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
    // A new grid starts on a clean track (a weekend moves on by itself).
    if (session.phase === 'countdown' && this.markedPhase !== 'countdown') this.renderer.clearMarks();
    this.markedPhase = session.phase;
    this.pursuitEvents.update(snap);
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
        // Our own crash is felt at once by RaceSense; others are a distant thud.
        if (ev.text.includes('DESLOTTED')) this.sound.play('crash', 0.3);
        else if (ev.kind === 'penalty' || ev.kind === 'warn') this.sound.play('crash');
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
      this.championship = recordRound(this.championship, snap.session.results, robots, this.driverIds());
      saveChampionship(this.championship);
      if (isFinished(this.championship)) {
        this.race?.pushEvent(championshipEndEvent(this.championship, snap.session.results, robots, this.driverIds()));
      }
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

  /** Persistent driver ids of the human cars: ours and the guests'. */
  private driverIds(): Map<number, string> {
    const ids = new Map<number, string>();
    if (this.profile.id) ids.set(this.localId, this.profile.id);
    for (const [peerId, carId] of this.roster.peerCars) {
      const id = this.roster.profiles.get(peerId)?.id;
      if (id) ids.set(carId, id);
    }
    return ids;
  }

  /** Replay, championship and rematch additions to the results screen. */
  private resultsExtra(snap: RaceSnapshot): ResultsExtra {
    const extra: ResultsExtra = { buttons: [] };
    if (this.replayRecorder.length > 30) {
      // A pursuit ends on a catch, not at a line: there is no photo finish.
      const photo = snap.session.pursuit ? null : photoFinish(this.replayRecorder.take(), snap.session.results);
      extra.buttons!.push({ action: 'replay', label: photo ? `Photo finish! (${formatPhotoGap(photo.gap)})` : 'Watch replay' });
    }
    if (snap.session.type === 'race' && this.championshipScored && this.championship) {
      const me = driverKey({ name: this.profile.name, carId: this.localId }, false, this.profile.id);
      const done = isFinished(this.championship);
      extra.html = `<h3 style="margin-top:14px">${done ? 'Final standings' : 'Championship standings'} — ${this.championship.name}</h3>${championshipTableHtml(this.championship, me)}`;
      extra.hideNext = true;
      if (!done) extra.buttons!.unshift({ action: 'champ-start', label: `Next round (${this.championship.round + 1}/${this.championship.rounds.length})`, primary: true });
    }
    const social = this.social.resultsHtml(snap);
    if (social) extra.html = (extra.html ?? '') + social;
    if (this.role === 'guest' && snap.session.type === 'race') {
      extra.hideNext = true;
      if (!this.spectator) extra.buttons!.push({ action: 'rematch', label: 'Vote for a rematch', primary: true });
    }
    // Post-race awards above anything else, and the shareable result card.
    if (snap.session.type === 'race') extra.html = this.progress.resultsAwardsHtml(snap, this.localId) + (extra.html ?? '');
    if (snap.session.results.length) extra.buttons!.push({ action: 'share-result', label: 'Share result' });
    return extra;
  }

  private updateHUD(snap: RaceSnapshot, driven = this.localCar(snap)): void {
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
    if (snap.session.type === 'race') this.standingsTiming.update(snap.session.clock, snap.cars, this.track.length);
    else this.standingsTiming.reset();
    const gaps = standingsGaps(snap.session, snap.cars, this.standingsTiming, this.track.length);
    const standings = [...snap.cars].sort((a, b) => a.position - b.position).map((c) => ({
      id: c.id, name: c.name, colorIndex: c.colorIndex,
      position: c.position, lap: c.lap, bestLap: c.bestLap, lastLap: c.lastLap,
      prefix: mine.includes(c.id) ? 'me' : 'other',
      ping: c.ping,
      gap: gaps.get(c.id) ?? '',
      ...(snap.session.joker && snap.session.type === 'race' ? { jokerDone: !!c.jokerDone } : {}),
      ...(snap.session.pursuit && snap.session.type === 'race' ? { out: !!c.pursuit?.out } : {}),
      ...(snap.session.pushToPass && snap.session.type === 'race' ? { push: c.push, drsArmed: !!c.drsArmed } : {}),
    }));
    // Time trial: the live gap to the ghost, and a fresh ghost when a lap beats it.
    let timeTrial: HUDData['timeTrial'] = null;
    if (this.mode === 'timetrial' && local && this.role === 'solo') {
      if (snap.session.phase === 'running') {
        const previousBest = this.timeTrial.best?.lapTime ?? null;
        const best = this.timeTrial.update(snap.session.clock, local, this.track, this.profile);
        this.medalProgress.timeTrialFrame(this.timeTrial, best, previousBest);
        if (best) {
          this.ui.toast(`New best lap ${best.lapTime.toFixed(3)} s — saved as your ghost`, 'good');
          this.sound.play('finish');
        }
      }
      const target = this.timeTrial.target;
      timeTrial = {
        delta: this.timeTrial.delta(snap.session.clock, local, this.track),
        vs: target ? target.label : 'no ghost yet — set a lap',
        sector: this.timeTrial.sectorDelta(local, this.track),
      };
    }
    this.medalProgress.frame(snap, local, this.mode === 'timetrial');
    const wk = snap.weekend;
    this.ui.updateHUD({
      mapName: this.map.name,
      theme: this.map.theme,
      session: snap.session,
      safety: snap.safety,
      speed: local?.speed ?? 0,
      maxSpeed: PHYSICS.maxSpeed,
      gripLoad: driven?.gripLoad ?? 0,
      cleanExit: this.sense.cleanExit,
      split: mine.length > 1,
      draft: local?.draft ?? 0,
      tandem: local?.tandem ?? 0,
      ...this.safetyHud(snap),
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
        ? `Host · ${this.roster.peerCars.size} rival(s)${this.roster.spectators.size ? ` · ${this.roster.spectators.size} watching` : ''}`
        : this.role === 'guest' ? (this.net.reconnecting ? 'Reconnecting…' : this.spectator ? 'Watching' : 'Connected') : this.split ? 'Split screen' : 'Solo',
      cameraMode: this.cameraModes[0],
      testingCustom: !!this.testMap,
      nextLaneChange,
      jumpStart: local?.jumpStart ?? false,
      events: snap.events,
      standings,
      timeTrial,
      push: pushHudInfo(snap.session, local, {
        inZone: !!local && snap.session.pushToPass === 'drs' && !!drsZoneAt(this.track, local.s),
        enabled: !!local && local.lap >= PUSH.drsFromLap && !snap.safety.active && snap.session.phase === 'running',
      }),
      sectors: local?.sectors,
      pursuit: local ? pursuitHudData(snap, local.id) : null,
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
        pursuit: pursuitHudData(snap, P2_ID),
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
    this.updatePerfOverlay(performance.now());

    // The big screen hears the car on camera (silent from the overview and in replays).
    const hearing = !this.menuOpen && !this.ui.hasModal && !this.bcReplay && shot !== 'overview' && !!focusCar
      && session.phase === 'running';
    if (hearing && focusCar) {
      this.sound.update(focusCar.speed, focusCar.speed > 2 ? 0.7 : 0, focusCar.slide, snap.safety.active, focusCar.gripLoad);
    } else {
      this.sound.update(0, 0, 0, false, 0);
    }
    this.sound.push(hearing && focusCar ? focusCar.push ?? null : null);
    this.updateHorns(hearing, focusCar);
    if (hearing && focusCar) this.sense.update(dt, focusCar, cars, this.track, false);
    else this.sense.silence(dt);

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
      awardsHtml: this.progress.podiumHtml(snap),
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
    this.net.spectatorJoin = false;
    this.setupNetwork('host', {}, false, true);
    this.openMenu();
    void this.openPartyRoom();
  }

  /** Party: open the PeerJS room whose link the QR code carries. */
  private async openPartyRoom(): Promise<void> {
    const session = this.net.generation;
    if (!this.net.active || !this.party) return;
    this.partyRoom = null;
    this.partyError = null;
    this.refreshMenu();
    try {
      const code = await this.net.hostRoom();
      if (this.net.generation !== session || !this.party) return;
      this.partyRoom = { code, link: roomLink(code, location.origin + location.pathname) };
    } catch (err) {
      if (this.net.generation !== session || !this.party) return;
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
    const photo = photoFinish(frames, this.snapshot?.session.results);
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
    this.ui.replayBar.show(photo ? `PHOTO FINISH · ${formatPhotoGap(photo.gap)}` : 'REPLAY');
  }

  private renderReplay(dt: number): void {
    const player = this.replay!;
    player.advance(dt);
    const view = player.sample(this.track);
    this.sound.update(0, 0, 0, false, 0);
    this.sense.silence(dt);
    this.sound.horn(0);
    this.renderer.update(dt, view.cars, this.replayFocus, this.cameraModes[0], view.safety);
    this.renderer.render();
    this.updatePerfOverlay(performance.now());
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
    // A fresh transport and an empty roster.
    this.net.start(role);
    this.social.reset();
    this.inheritedPin = null;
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
    this.hostName = '';
    this.hostSetup = null;
    this.sharedSetup = role === 'guest' || localStorage.getItem('slotcar.sharedSetup') !== 'off';
    this.carIdAssigned = false;
    this.spectator = false;
    this.localId = 0;
    this.menuOpen = false;
    this.ui.hideMenu();
    this.loadMap(this.map);
    if (showPanel) this.ui.showNetwork(role, this.peerNameList(), P2P.useStun, { ...prefill, pin: this.roomPin });
  }

  /**
   * Guest arriving through a `#room=` link: connect in the background and go
   * straight to the menu, so the driver can pick a name, colour and car while
   * the host gets the race ready. Progress shows as toasts; only a failed
   * join falls back to the room panel, where the code can be tried again.
   */
  private async joinRoomFromLink(code: string, prepared = false): Promise<void> {
    if (!prepared) {
      this.net.spectatorJoin = false;
      this.setupNetwork('guest', {}, false);
    }
    this.openMenu();
    const session = this.net.generation;
    this.ui.setNetLog(`Joining room ${code}…`);
    try {
      await this.net.joinRoom(code);
    } catch (err) {
      if (this.net.generation !== session || this.role !== 'guest') return;
      this.ui.toast(`Could not join room ${code}: ${(err as Error).message}`, 'warn');
      this.menuOpen = false;
      this.ui.hideMenu();
      this.ui.showNetwork('guest', this.peerNameList(), P2P.useStun, { room: code });
    }
  }

  /**
   * The game's side of the network session: what the protocol may read and
   * change in the race, the map and the screen. Everything else (transport,
   * roster, message routing, reconnects) lives in `NetSession`.
   */
  private netHost(): NetHost {
    return {
      toast: (text, kind) => this.ui.toast(text, kind),
      netLog: (text) => this.ui.setNetLog(text),
      peersChanged: () => this.ui.setNetPeers(this.peerNameList()),
      playersChanged: () => {
        this.ui.updateMenuPlayers(this.menuData());
        this.social.rosterChanged();
      },
      refreshMenu: () => this.refreshMenu(),

      // ----- Host -----
      currentMap: () => this.map,
      hostName: () => (this.party ? 'Party' : this.profile.name),
      isParty: () => this.party,
      roomSetup: () => this.roomSetup(),
      sharedSetup: () => this.sharedSetup,
      sessionRunning: () => this.race?.session.phase === 'running',
      hasCar: (carId) => !!this.race?.getCar(carId),
      addGuestCar: (carId, peerId, profile) => {
        this.race?.addCar(carId, profile.name, profile.colorIndex, false, profile.design, this.peerSetup(peerId), profile.cosmetics);
      },
      setCarHuman: (carId, human) => {
        const car = this.race?.getCar(carId);
        if (car) car.robot = !human;
        // A driver back in a car the AI looked after (host migration) takes
        // the wheel again.
        if (human) this.aiDrivers.delete(carId);
      },
      applyGuestProfile: (carId, peerId, profile) => {
        const car = this.race?.getCar(carId);
        if (car) {
          car.name = profile.name;
          car.colorIndex = profile.colorIndex;
          car.design = profile.design;
          car.cosmetics = profile.cosmetics;
          // With a shared setup the car keeps the host's magnet and gearing.
          car.setup = this.peerSetup(peerId);
        }
      },
      setWeekendReady: (carId, ready) => {
        this.race?.setReady(carId, ready);
        this.closeOverlayForLaunch();
      },
      lobbyInfo: () => this.lobbyInfo(),
      startRematch: () => {
        if (this.race?.session.phase !== 'finished' || this.ui.editorOpen) return;
        this.startSession('race');
      },
      roomPin: () => this.inheritedPin ?? this.roomPin,
      roomCapacity: () => MAX_GUESTS,

      // ----- Guest -----
      localProfile: () => this.profile,
      onWelcome: (msg) => {
        this.net.claim = null;
        this.localId = msg.carId;
        this.hostName = msg.hostName;
        this.hostParty = !!msg.party;
        this.carIdAssigned = true;
        this.spectator = !!msg.spectator;
        this.ui.setNetLog(msg.spectator ? 'You are watching the race.'
          : msg.rejoined ? `Reconnected — back in car ${msg.carId + 1}.` : `You are racing as car ${msg.carId + 1}.`);
        this.ui.updateMenuPlayers(this.menuData());
      },
      onMap: (map) => {
        const changed = this.map.id !== map.id;
        this.testMap = null;
        this.loadMap(map);
        if (changed && this.carIdAssigned) this.ui.toast(`The host picked ${map.name}`, 'info');
        this.refreshMenu();
      },
      onSetup: (setup, shared) => {
        if (this.hostSetup && shared !== this.sharedSetup) {
          this.ui.toast(shared ? 'The host set one setup for every car' : 'The host lets every driver tune their own car', 'info');
        }
        this.hostSetup = sanitizeSetup(setup);
        this.sharedSetup = shared;
        this.refreshMenu();
      },
      onSnapshot: (snapshot, at) => {
        // A guest still customising in the menu is put on the grid when
        // the host starts a session, so the lights never go out unseen.
        if (snapshot.session.phase === 'countdown' && this.snapshot?.session.phase !== 'countdown'
          && this.menuOpen && !this.spectator && !this.ui.hasModal && !this.ui.editorOpen) {
          this.menuOpen = false;
          this.ui.hideMenu();
        }
        this.snapshot = snapshot;
        this.netBuffer.push(snapshot, at);
        // The newest visual for our own car also steers its prediction.
        if (this.carIdAssigned && !this.spectator) {
          const own = snapshot.cars.find((c) => c.id === this.localId);
          if (own) this.predictor.reconcile(own, this.track, at);
        }
        if (snapshot.session.phase !== 'idle' && snapshot.session.phase !== 'finished'
          && this.ui.hasOverlay && !this.menuOpen) this.ui.closeModal();
      },
      onLobby: (nudge) => {
        if (nudge && !this.spectator && !this.roster.lobbyReady.has(this.localId)) {
          this.ui.toast('The host wants to start — open the menu and press READY', 'warn');
        }
        this.refreshMenu();
      },
      onReject: (reason) => {
        const code = this.net.joinedRoom;
        this.ui.toast(`The host refused the connection: ${reason}`, 'warn');
        if (/PIN/i.test(reason) && code) {
          const pin = window.prompt(`Room ${code} is locked. Enter its PIN:`) ?? '';
          if (pin.trim()) {
            const spectate = this.net.spectatorJoin;
            this.net.stop();
            this.setupNetwork('guest', {}, false);
            this.net.spectatorJoin = spectate;
            this.net.pin = pin.trim();
            void this.joinRoomFromLink(code, true);
            return;
          }
        }
        this.leaveNetwork();
      },
      onHostGone: (code) => void this.onHostGone(code),
      onSocial: (peerId, msg) => this.social.onMessage(peerId, msg),
      peerLeft: (peerId) => this.social.peerLeft(peerId),
      linkChanged: () => {
        // The link dropped: whoever answers the room code next may be a
        // successor host (see onHostGone), so ask for our car by the id it
        // has in the migration plan. The old host, if it comes back, knows
        // us by token first and ignores the claim.
        if (this.role === 'guest' && this.net.reconnecting && this.snapshot && this.carIdAssigned && !this.spectator) {
          this.net.claim = planMigration(this.snapshot)?.mapId(this.localId) ?? null;
        }
        this.updateNetOverlay();
      },
    };
  }

  /**
   * Guest: reconnecting gave up — the host left. Every guest runs the same
   * plan from its last snapshot: the connected driver with the lowest car id
   * reclaims the room code and carries the race on, the others rejoin it and
   * claim their cars back. If that fails, offer to re-host by hand.
   */
  private async onHostGone(code: string | null): Promise<void> {
    if (this.migrating) return;
    const snap = this.snapshot;
    const plan = snap && code ? planMigration(snap) : null;
    if (!snap || !code || !plan) {
      this.hostLeft(code, snap);
      return;
    }
    this.migrating = true;
    try {
      const heir = snap.cars.find((c) => c.id === plan.successor);
      const ok = !this.spectator && plan.successor === this.localId
        ? await this.takeOverRoom(code, snap, plan.successor)
        : await this.rejoinMigratedRoom(code, this.spectator ? null : plan.mapId(this.localId), heir?.name ?? 'another driver');
      if (!ok) this.hostLeft(code, snap);
    } finally {
      this.migrating = false;
    }
  }

  /** The automatic migration is over and failed: show the "host left" banner. */
  private hostLeft(code: string | null, snap: RaceSnapshot | null): void {
    const canHost = !!snap && !this.spectator && snap.cars.some((c) => c.id === this.localId);
    this.lostRoom = canHost && snap ? { code, snap } : null;
    this.netOverlay.setNotice(
      `The host left${code ? ` room ${code}` : ''}.${canHost ? ' Re-host the race so the others can rejoin?' : ''}`,
      canHost,
    );
  }

  /** "Host a new room" on the host-left banner: carry the race on from the
   * last snapshot under the old code if the server has it free, or a new one. */
  private async rehostAfterLoss(): Promise<void> {
    const lost = this.lostRoom;
    if (!lost || this.migrating) return;
    this.migrating = true;
    try {
      if (!await this.takeOverRoom(lost.code, lost.snap, this.localId)) {
        this.netOverlay.setNotice(null);
        this.setupNetwork('host');
      }
    } finally {
      this.migrating = false;
    }
  }

  /**
   * Become the host: seed a fresh authority from the last snapshot (our car
   * becomes car 0, every other car is AI-driven until its driver claims it
   * back), then open the room — under the old code when there is one.
   */
  private async takeOverRoom(code: string | null, snap: RaceSnapshot, successor: number): Promise<boolean> {
    const plan = planMigration(snap, successor);
    if (!plan) return false;
    const pin = this.net.pin;
    this.netOverlay.setNotice(code ? `The host left — taking over room ${code}…` : 'Opening a new room…');
    this.setupNetwork('host', {}, false);
    const race = this.race;
    if (!race) return false;
    this.inheritedPin = pin;
    race.restore(snap, plan.mapId, new Set(plan.robots));
    this.aiDrivers.clear();
    for (const id of plan.robots) this.aiDrivers.set(id, new AIDriver(id, this.difficulty));
    for (const id of plan.claimable) this.roster.claimable.add(id);
    this.roster.reserveCarIds(race.cars.map((c) => c.id), P2_ID);
    this.localId = 0;
    this.sessionLive = true;
    this.lostRoom = null;
    const session = this.net.generation;
    try {
      const opened = code ? await this.net.reclaimRoom(code) : await this.net.hostRoom();
      if (this.net.generation !== session) return true;
      this.netOverlay.setNotice(null);
      this.ui.toast(`You are hosting room ${opened} now — the race goes on`, 'good');
    } catch (err) {
      if (this.net.generation !== session) return true;
      // The old code is still held: keep the race and open a new room.
      try {
        const opened = await this.net.hostRoom();
        if (this.net.generation !== session) return true;
        this.ui.toast(`Room ${code} was not free — the race goes on in room ${opened}. Share the new link.`, 'warn');
        this.ui.showNetwork('host', this.peerNameList(), P2P.useStun, { pin: this.inheritedPin ?? this.roomPin });
      } catch {
        this.ui.toast(`Could not open a room: ${(err as Error).message}`, 'warn');
      }
      this.netOverlay.setNotice(null);
    }
    return true;
  }

  /** Rejoin the old room code once the successor holds it, and claim our
   * car (its id under the new host) back. */
  private async rejoinMigratedRoom(code: string, claim: number | null, heir: string): Promise<boolean> {
    // Same transport, same view: the last snapshot stays on screen until
    // the new host's first one replaces it.
    this.netOverlay.setNotice(`The host left — ${heir} is taking over room ${code}…`);
    this.net.claim = claim;
    const session = this.net.generation;
    const deadline = performance.now() + REJOIN_WINDOW_MS;
    while (performance.now() < deadline) {
      await new Promise((r) => window.setTimeout(r, REJOIN_DELAY_MS));
      if (this.net.generation !== session) return true;
      try {
        await this.net.joinRoom(code);
        if (this.net.generation !== session) return true;
        this.netOverlay.setNotice(null);
        this.ui.toast(`${heir} is hosting now — back in the race`, 'good');
        return true;
      } catch { /* the successor may not hold the code yet */ }
    }
    return this.net.generation !== session;
  }

  /** What the social layer may read and do. */
  private socialEnv(): SocialEnv {
    return {
      role: () => this.role,
      party: () => this.party,
      hostParty: () => this.hostParty,
      spectator: () => this.spectator,
      localId: () => this.localId,
      localProfile: () => this.profile,
      roster: () => this.roster,
      driverIds: () => this.driverIds(),
      send: (peerId, msg) => this.net.send(peerId, msg),
      sendToHost: (msg) => this.net.sendToHost(msg),
      toast: (text, kind) => this.ui.toast(text, kind),
      hideReactions: () => this.settings.hideReactions,
    };
  }

  private leaveNetwork(): void {
    // Closes the transport, forgets the roster and goes back to solo.
    this.net.stop();
    this.social.reset();
    this.net.claim = null;
    this.inheritedPin = null;
    this.lostRoom = null;
    this.netOverlay.setNotice(null);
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
    this.testMap = null;
    this.hostName = '';
    this.hostSetup = null;
    this.sharedSetup = localStorage.getItem('slotcar.sharedSetup') !== 'off';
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

  /**
   * Connect the features that report progress to the achievements: medals
   * won in time trial (seeded silently from the medal book first, so medals
   * earned before achievements existed still count), passes made while
   * boosting, and the party phones' Driver of the Day vote for the awards.
   */
  private wireProgressHooks(): void {
    const book = loadMedalBook();
    for (const map of BUILTIN_MAPS) {
      const medal = bestMedal(map, book);
      if (medal) this.progress.record({ type: 'medal', carId: this.localId, circuit: map.id, medal }, this.localId, true);
    }
    progressEvents.on('medalEarned', (e) => {
      this.progress.record({ type: 'medal', carId: this.localId, circuit: e.mapId, medal: e.medal }, this.localId);
    });
    this.pushToPassHooks.onOvertake((e) => {
      // DRS passes are part of the racing; the achievement is for boost.
      if (this.spectator || e.kind !== 'boost' || e.carId !== this.localId) return;
      this.progress.record({ type: 'boostOvertake', carId: e.carId, passedId: e.passedId }, this.localId);
    });
    this.social.onDotdResult((r) => {
      this.setDriverOfTheDayVotes(r.totalVotes > 0 ? new Map(r.tally.map((t) => [t.carId, t.votes])) : null);
    });
  }

  /** Driver of the Day decided outside the stats (a host pick or the
   * phone vote): a car id, or null to go back to the computed pick. */
  setDriverOfTheDay(driverId: number | null): void {
    this.progress.setDriverOfTheDay(driverId);
  }

  /** Driver of the Day by votes: car id → number of votes (null clears). */
  setDriverOfTheDayVotes(tally: VoteTally | null): void {
    this.progress.setDriverOfTheDayVotes(tally);
  }

  /** The car whose achievements this screen tracks (none for the party
   * screen, a spectator or a guest still waiting for its car). */
  private trackedCarId(): number | null {
    if (this.party || this.spectator) return null;
    if (this.role === 'guest' && !this.carIdAssigned) return null;
    return this.localId;
  }

  /** Change and persist the racer profile, and put it on the car at once:
   * the host/solo car directly, a guest's car via the host. */
  private updateProfile(change: Partial<PlayerProfile>): void {
    this.profile = sanitizeProfile({ ...this.profile, ...change });
    saveProfile(this.profile);
    if (this.role === 'guest') {
      this.net.sendToHost({ type: 'profile', ...this.profile });
    } else {
      const car = this.race?.getCar(this.localId);
      if (car) {
        car.name = this.profile.name;
        car.colorIndex = this.profile.colorIndex;
        car.design = this.profile.design;
        car.cosmetics = this.profile.cosmetics;
        car.setup = this.profile.setup;
      }
      if (this.role === 'host' && change.setup) this.shareSetup();
      if (this.role === 'host' && change.name) this.social.rosterChanged();
    }
    this.refreshMenu();
  }

  /** Host: the setup a guest's car runs — the host's when it is shared. */
  private peerSetup(peerId: number): CarSetup {
    return this.sharedSetup ? this.roomSetup() : this.roster.profiles.get(peerId)?.setup ?? DEFAULT_SETUP;
  }

  /** Host: give every guest car its setup and tell the guests the rule. */
  private shareSetup(): void {
    for (const [peerId, carId] of this.roster.peerCars) {
      const car = this.race?.getCar(carId);
      if (car) car.setup = this.peerSetup(peerId);
    }
    if (this.sharedSetup) {
      for (const parked of this.roster.parked.values()) {
        const car = this.race?.getCar(parked.carId);
        if (car) car.setup = this.roomSetup();
      }
    }
    this.net.send(null, { type: 'setup', setup: this.roomSetup(), shared: this.sharedSetup });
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
  private startSession(type: 'practice' | 'qualifying' | 'race', mode: Mode = 'race', championshipRound = false): void {
    if (this.role === 'guest') {
      this.ui.toast('Only the host can control the session', 'warn');
      return;
    }
    this.setMode(mode);
    if (!this.race) return;
    this.testMap = null;
    this.championshipLive = false;
    this.applyRaceLength(championshipRound);
    if (this.race.weekendActive) this.race.cancelWeekend();
    this.race.startSession(type);
    this.afterSessionBegin();
  }

  /** Host/solo: begin the chained F1-style weekend (practice → qualifying → race). */
  private startWeekend(championshipRound = false): void {
    if (this.role === 'guest') {
      this.ui.toast('Only the host can start the race weekend', 'warn');
      return;
    }
    this.setMode('race');
    if (!this.race) return;
    this.testMap = null;
    this.championshipLive = false;
    this.applyRaceLength(championshipRound);
    this.race.startWeekend();
    this.afterSessionBegin();
  }

  /** Shared post-begin bookkeeping for every session start. */
  private afterSessionBegin(): void {
    this.renderer.clearMarks();
    this.sense.reset();
    // A fresh session restarts event ids at 1; reset the sound cursor so its
    // first countdown and events are not swallowed by the previous session.
    this.lastEventId = 0;
    this.lastCountdownBeep = -1;
    this.lastLightsBeep = 0;
    this.wasSafetyActive = false;
    this.championshipScored = false;
    this.net.cancelRematch();
    this.timeTrial.reset();
    this.replayRecorder.clear();
    this.stopReplay();
    this.sessionLive = true;
    this.menuOpen = false;
    this.ui.hideMenu();
    this.ui.closeModal();
    // Every new session asks the guests to ready up again.
    this.lobbyBlocked = { action: '', at: 0 };
    if (this.role === 'host' && this.roster.lobbyReady.size > 0) {
      this.roster.lobbyReady.clear();
      this.net.broadcastLobby();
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
    if (this.championship.roundFormat === 'weekend') this.startWeekend(true);
    else this.startSession('race', 'race', true);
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
      this.net.sendToHost({ type: 'ready', ready: !youReady });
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
        const ready = !this.roster.lobbyReady.has(this.localId);
        this.roster.setLobbyReady(this.localId, ready);
        this.net.sendToHost({ type: 'lobby-ready', ready });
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
          `throttle ${keysLabel(k.throttle)}, lane change ${keysLabel(k.lane)}, horn ${keysLabel(k.horn)}, push-to-pass ${keysLabel(k.boost)}`,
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
        this.updateSettings({ ...this.settings, raceMode: payload === 'joker' || payload === 'pursuit' ? payload : 'classic' });
        return;
      case 'set-push-to-pass':
        if (this.role === 'guest') { this.ui.toast('The host decides on push-to-pass', 'warn'); return; }
        this.updateSettings({
          ...this.settings,
          pushToPass: PUSH_TO_PASS_OPTIONS.find((o) => o.id === payload)?.id ?? 'off',
        });
        return;
      case 'toggle-rear-knock':
        if (this.role === 'guest') { this.ui.toast('The host decides on knock-offs', 'warn'); return; }
        this.updateSettings({ ...this.settings, rearKnockOff: !this.settings.rearKnockOff });
        this.refreshMenu();
        return;
      case 'set-deslot-penalty':
        if (this.role === 'guest') { this.ui.toast('The host decides on the deslot penalty', 'warn'); return; }
        this.updateSettings({ ...this.settings, deslotPenalty: sanitizeDeslotPenalty(payload) });
        this.refreshMenu();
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
      case 'update':
        // Reloading drops a live room: never do it from under a race.
        if (this.role !== 'solo') {
          this.ui.toast('Leave the room first — updating reloads the game', 'warn');
          return;
        }
        applyUpdate();
        return;
      case 'install':
        if (await promptInstall()) this.ui.toast('Installed — SlotCar Arena now opens like an app', 'good');
        this.refreshMenu();
        return;
      case 'laptimes':
        if (this.snapshot) this.ui.showLapTimes(this.snapshot.cars, this.localId, this.snapshot.session.bestSectors);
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
        this.net.spectatorJoin = false;
        this.setupNetwork('guest');
        return;
      case 'spectate':
        this.net.spectatorJoin = true;
        this.setupNetwork('guest');
        return;
      case 'leave-net':
        this.leaveNetwork();
        return;
      case 'rematch':
        if (this.role === 'guest') {
          this.net.sendToHost({ type: 'rematch', want: true });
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
      case 'set-cosmetic': {
        // Only unlocked items: anything else falls back to the default.
        const slot = payload?.slot as string;
        if (!['finish', 'livery', 'number', 'horn'].includes(slot)) return;
        this.updateProfile({ cosmetics: this.progress.allowed({ ...this.profile.cosmetics, [slot]: payload.value }) });
        return;
      }
      case 'achievements':
        this.progress.openPanel(this.ui.modalApi);
        return;
      case 'share-result': {
        const snap = this.snapshot;
        if (!snap || !snap.session.results.length) return;
        const outcome = await this.progress.shareCard(snap, this.map, this.localId);
        if (outcome === 'downloaded') this.ui.toast('Result card saved as an image', 'good');
        else if (outcome === 'failed') this.ui.toast('Could not create the result card', 'warn');
        return;
      }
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
        this.timeTrial.load(this.map.id, this.map.name, this.track.length);
        this.medalProgress.loadCircuit(this.map, this.timeTrial, true);
        showTimeTrial(this.ui.modalApi, {
          mapName: this.map.name, best: this.timeTrial.best, rival: this.timeTrial.rival,
          medals: this.medalProgress.medalInfo(this.timeTrial), target: this.timeTrial.targetPref,
        });
        return;
      case 'tt-target':
        this.timeTrial.setTarget(String(payload) as GhostTarget);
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
        if (!ghostIsCurrent(ghost)) this.ui.toast('It was set before the handling changed, so its time may be out of reach', 'info');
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
        const p = payload as { name: string; rounds: string[]; format: 'race' | 'weekend'; pursuit?: boolean };
        this.championship = createChampionship(p.name, p.rounds, p.format, { pursuit: p.pursuit === true });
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
      case 'edit-map':
      case 'edit-active-track': {
        const map = this.store.get(action === 'edit-map' ? String(payload) : this.map.id);
        if (!map) return;
        this.testMap = null;
        this.ui.showEditor(map, true);
        return;
      }
      case 'copy-map':
      case 'copy-active-track': {
        // A built-in circuit is never changed: the editor gets a copy under a
        // new id, saved beside it as one of the player's own tracks.
        const map = this.findMap(action === 'copy-map' ? String(payload) : this.map.id);
        if (!map) return;
        this.testMap = null;
        this.ui.showEditor({ ...copyOfMap(map, map.name), author: this.profile.name || 'You' });
        return;
      }
      case 'edit-track':
        // Back into the editor from a test drive — the draft comes back
        // exactly as it was raced, points and all.
        if (this.testMap) this.ui.showEditor(this.testMap, !!this.store.get(this.testMap.id));
        return;
      case 'save-map': {
        const saved = payload as MapDefinition;
        try {
          this.store.save(saved);
          this.ui.toast(`Saved "${saved.name}"`, 'good');
        } catch (err) { this.ui.toast((err as Error).message, 'warn'); return; }
        // The circuit on the grid was just edited: race the new layout, not
        // the one it had when it was selected.
        if (this.role !== 'guest' && this.map.id === saved.id) {
          const stored = this.store.get(saved.id);
          if (stored) this.loadMap(stored);
        }
        return;
      }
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
        try {
          this.store.remove(String(payload));
          this.ui.closeModal();
        } catch (err) { this.ui.toast((err as Error).message, 'warn'); }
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
      case 'set-room-pin': {
        // Only new joins are checked; drivers already in stay in.
        this.roomPin = String(payload ?? '').slice(0, 12);
        this.inheritedPin = null;
        try {
          if (this.roomPin) localStorage.setItem('slotcar.roomPin', this.roomPin);
          else localStorage.removeItem('slotcar.roomPin');
        } catch { /* private mode: the PIN lasts for this tab */ }
        this.ui.toast(this.roomPin ? 'Room PIN set — new players must enter it' : 'Room PIN removed', 'info');
        return;
      }
      case 'host-room': {
        if (!this.net.active) return null;
        const code = await this.net.hostRoom();
        return { code, link: roomLink(code, location.origin + location.pathname) };
      }
      case 'guest-join-room':
        await this.net.joinRoom(String(payload));
        return;
      case 'host-invite': {
        const code = await this.net.createInvite();
        return code ? codeToLink(code) : '';
      }
      case 'host-accept':
        await this.net.acceptAnswer(String(payload));
        return;
      case 'guest-answer': {
        const code = await this.net.answerInvite(String(payload));
        return code ? codeToLink(code) : '';
      }
      default:
        console.warn('Unknown UI action', action);
    }
  }
}
