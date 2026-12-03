import { BUILTIN_MAPS } from '../track/builtinMaps';
import { MapStore } from '../track/MapStore';
import { TrackModel } from '../track/TrackModel';
import { readMapFile, downloadMap } from '../track/MapFormat';
import { RaceManager } from '../game/RaceManager';
import {
  clamp, emptyInput, CAR_COLORS, type CameraMode, type CarInput, type CarVisual,
  type Difficulty, type MapDefinition, type RaceSnapshot,
} from './types';
import { PHYSICS } from '../physics/CarPhysics';
import { GameRenderer } from '../render/GameRenderer';
import { codeToLink, inviteCodeFromLocation, P2P, roomCodeFromLocation, type NetMessage } from '../net/P2P';
import { roomLink } from '../net/signalling';
import { SnapshotBuffer } from '../net/SnapshotBuffer';
import { OwnCarPredictor } from '../net/OwnCarPredictor';
import { UI, type MenuData } from '../ui/UI';
import { AIDriver } from '../game/AIDriver';
import { hornLevel, SoundManager } from '../audio/SoundManager';
import { cleanName, loadProfile, sanitizeProfile, saveProfile, type PlayerProfile } from './Profile';
import { PAD } from '../ui/controls';

const AI_BASE = 100;

type Role = 'solo' | 'host' | 'guest';

/** Top-level controller: input, simulation authority, networking and UI. */
export class Game {
  private canvas: HTMLCanvasElement;
  private renderer: GameRenderer;
  private ui: UI;
  private store = new MapStore();

  private map: MapDefinition = BUILTIN_MAPS[0];
  private track: TrackModel;
  private race: RaceManager | null = null;
  private p2p: P2P | null = null;
  private role: Role = 'solo';
  /** Name, paint and body, remembered in local storage between visits. */
  private profile: PlayerProfile = loadProfile();
  private localId = 0;
  private snapshot: RaceSnapshot | null = null;
  /** Guest-side buffer: turns the host's periodic snapshots into smooth motion. */
  private netBuffer = new SnapshotBuffer();
  /** Guest-side prediction of the local car: same physics, live input,
   * eased toward the host's authoritative snapshots every arrival. */
  private predictor = new OwnCarPredictor();

  private keys = new Set<string>();
  /** Polled once per frame: right trigger = throttle, A/RB = lane change. */
  private gamepad = { throttle: 0, brake: false, lane: false, horn: false, connected: false };
  private gamepadPrev = new Set<number>();
  private pointerDown = false;
  private rightDown = false;
  private panning = false;
  private lastPointer = { x: 0, y: 0 };
  private touchPoints = new Map<number, { x: number; y: number }>();
  private gesture: { dist: number; mx: number; my: number } | null = null;
  private cameraMode: CameraMode = 'follow';
  /** The map being test-driven from the editor, if any — gives the HUD its
   * "back to the editor" button so a test lap is never a one-way trip. */
  private testMap: MapDefinition | null = null;

  private menuOpen = true;
  private resultShown = false;
  private lastFrame = 0;
  private lastBroadcast = 0;
  private lastInputSend = 0;
  private seq = 0;
  private nextCarId = 1;

  private peerCars = new Map<number, number>();
  /** Each connected guest's racer profile (name, paint, body), by peer id. */
  private peerProfiles = new Map<number, PlayerProfile>();
  /** The host's racer name, learned from the welcome message on guests. */
  private hostName = '';
  /** Guests: the welcome message has assigned our car id. Until then
   * localId is a meaningless 0 and nothing may be predicted or replaced. */
  private carIdAssigned = false;
  private remoteInputs = new Map<number, CarInput>();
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

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.canvas = canvas;
    this.renderer = new GameRenderer(canvas);
    this.ui = new UI(uiRoot, (action, payload) => this.handleAction(action, payload));
    this.track = new TrackModel(this.map);
    this.renderer.loadTrack(this.track);
    this.createAuthority();
    this.bindInput();
    window.addEventListener('resize', () => this.renderer.resize());
    // Closing the tab tears the data channels down cleanly, so the others
    // see the driver leave at once instead of after a long ICE timeout,
    // and a host's room code is released on the PeerJS server.
    window.addEventListener('pagehide', () => this.p2p?.close());
    this.ui.showMenu(this.menuData());
    // Opening a shared link joins the race by itself: a `#room=` link
    // connects straight through the PeerJS room; a manual `#sca=` invite
    // opens the guest panel with the reply generated automatically.
    const linkedRoom = roomCodeFromLocation();
    const linkedInvite = linkedRoom ? null : inviteCodeFromLocation();
    if (linkedRoom) this.setupNetwork('guest', { room: linkedRoom });
    else if (linkedInvite) this.setupNetwork('guest', { invite: linkedInvite });
    if (import.meta.env.DEV) (window as any).__game = this;
    requestAnimationFrame(this.frame);
  }

  // ---------- Setup ----------

  private createAuthority(): void {
    this.race = new RaceManager(this.track);
    this.race.setSafetyCarEnabled(this.safetyCarEnabled);
    this.race.addCar(0, this.profile.name, this.profile.colorIndex, false, this.profile.design);
    for (const [peerId, carId] of this.peerCars) {
      const peer = this.peerProfiles.get(peerId);
      this.race.addCar(
        carId, peer?.name ?? `Player ${carId}`, peer?.colorIndex ?? carId % CAR_COLORS.length,
        false, peer?.design,
      );
    }
    this.nextCarId = Math.max(0, ...this.peerCars.values()) + 1;

    this.aiDrivers.clear();
    if (this.role !== 'guest') {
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
    if (this.role === 'guest') {
      this.race = null;
    } else {
      this.createAuthority();
    }
    this.snapshot = null;
    this.netBuffer.clear();
    this.predictor.clear();
    this.resultShown = false;
    if (this.role !== 'guest' && this.p2p) this.p2p.send(null, { type: 'map', map });
  }

  private peerNameList(): string[] {
    return [...this.peerProfiles.values()].map((p) => p.name);
  }

  private menuData(): MenuData {
    return {
      maps: BUILTIN_MAPS,
      customMaps: this.store.list(),
      activeMapId: this.map.id,
      playerName: this.profile.name,
      colorIndex: this.profile.colorIndex,
      design: this.profile.design,
      role: this.role,
      netStatus: this.role === 'host' ? 'Hosting' : this.role === 'guest' ? 'Connected' : 'Offline',
      players: this.playersInfo(),
      isMultiplayer: this.role !== 'solo',
      aiCount: this.aiCount,
      difficulty: this.difficulty,
      soundEnabled: this.sound.enabled,
      safetyCarEnabled: this.safetyCarEnabled,
      testingCustom: !!this.testMap,
    };
  }

  /** Human drivers for the menu's session players panel. */
  private playersInfo(): MenuData['players'] {
    const players: MenuData['players'] = [{
      name: this.profile.name, carId: this.localId, colorIndex: this.profile.colorIndex,
      isLocal: true, isHost: this.role === 'host',
    }];
    if (this.role === 'guest') {
      // The guest knows the host by name; the rest of the grid arrives via
      // snapshots, which also carry everyone's paint.
      const host = this.snapshot?.cars.find((c) => c.id === 0);
      players.push({
        name: this.hostName || 'Host', carId: 0, colorIndex: host?.colorIndex ?? 0,
        isLocal: false, isHost: true,
      });
      for (const car of this.snapshot?.cars ?? []) {
        if (car.id === 0 || car.id === this.localId || car.id >= AI_BASE) continue;
        players.push({ name: car.name, carId: car.id, colorIndex: car.colorIndex, isLocal: false, isHost: false });
      }
    } else {
      for (const [peerId, carId] of this.peerCars) {
        const peer = this.peerProfiles.get(peerId);
        players.push({
          name: peer?.name ?? `Player ${carId}`, carId,
          colorIndex: peer?.colorIndex ?? carId % CAR_COLORS.length, isLocal: false, isHost: false,
        });
      }
    }
    return players;
  }

  private refreshMenu(): void {
    if (this.menuOpen) this.ui.showMenu(this.menuData());
  }

  // ---------- Main loop ----------

  private frame = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    // The track editor covers the screen: a test drive parked behind it must
    // freeze, exactly like the menu does.
    const active = !this.menuOpen && !this.ui.hasOverlay && !this.ui.editorOpen && !this.ui.isRotationLocked;
    this.pollGamepad(active);
    // A multiplayer room is a shared, live world: the host opening the menu
    // or the invite panel must not freeze everyone else's race (and a guest
    // can only join a running room if it keeps running). Only a solo game
    // pauses behind an overlay; in a room the local driver just lets go.
    const simulate = active || (this.role === 'host' && !this.ui.editorOpen);

    if (simulate && this.role !== 'guest' && this.race) {
      const inputs = this.collectInputs(dt, active);
      this.race.update(dt, inputs);
      for (const input of inputs.values()) input.pitToggle = false;
      this.localInputOneShot.pitToggle = false;
      this.snapshot = this.race.snapshot();
      // 33 ms snapshots (30 Hz) feed the guests' interpolation buffers with
      // fine enough steps that the render delay can stay under ~100 ms.
      if (this.p2p && now - this.lastBroadcast > 33) {
        this.p2p.send(null, { type: 'state', snapshot: this.snapshot });
        this.lastBroadcast = now;
      }
      this.playSessionSounds(this.snapshot);
    }

    // Guests always stream their input — a released, all-zero input while a
    // menu is open — so the host never keeps a stale throttle held down.
    if (this.role === 'guest' && this.p2p && now - this.lastInputSend > 33) {
      const input = active ? this.localInput() : emptyInput();
      this.p2p.sendToHost({
        type: 'input', seq: ++this.seq, throttle: input.throttle,
        brake: input.brake, laneChangeHeld: input.laneChangeHeld, horn: input.horn,
      });
      this.lastInputSend = now;
    }

    const local = this.snapshot ? this.localCar(this.snapshot) : undefined;
    // The guest's own car is predicted locally from live input at full frame
    // rate, so it answers the controller immediately like the host player's
    // car instead of a delayed remote one. Every arrival reconciles it back
    // toward the host's authoritative state.
    const ghost = active && this.role === 'guest' && this.carIdAssigned && this.snapshot
      ? this.predictor.update(dt, this.localInput(), this.snapshot, this.track, now)
      : null;
    const driven = ghost ?? local;
    // A frozen frame (menu or editor open) must not leave the engine droning
    // at its last speed for as long as the overlay stays up.
    if (!active) this.sound.update(0, 0, 0, false, 0);
    else this.sound.update(
      driven?.speed ?? 0,
      driven ? this.localInput().throttle : 0,
      driven?.slide ?? 0,
      this.snapshot?.safety.active ?? false,
      driven?.gripLoad ?? 0,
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
      if (view) {
        // Everyone else glides between the host's snapshots; our own car
        // is the locally predicted ghost.
        const cars = ghost
          ? view.cars.map((c) => (c.id === this.localId ? ghost : c))
          : view.cars;
        this.renderer.update(dt, cars, this.localId, this.cameraMode, view.safety, startLights);
      } else {
        this.renderer.update(dt, this.snapshot.cars, this.localId, this.cameraMode, this.snapshot.safety, startLights);
      }
    } else {
      this.renderer.update(dt, [], this.localId, this.cameraMode);
    }
    this.renderer.render();
    requestAnimationFrame(this.frame);
  };

  private localInputOneShot: CarInput = emptyInput();

  /** Every car's horn, heard from the local car: your own at full volume,
   * rivals fading with distance. */
  private updateHorns(active: boolean, listener: CarVisual | undefined): void {
    if (!active || !this.snapshot) { this.sound.horn(0); return; }
    const here = listener ? this.track.pointAt(listener.s, listener.lateral) : null;
    let level = active && this.localInput().horn ? 1 : 0;
    for (const car of this.snapshot.cars) {
      if (!car.horn || car.id === this.localId) continue;
      const at = car.deslotted ? car.world : this.track.pointAt(car.s, car.lateral);
      const distance = here ? Math.hypot(at.x - here.x, at.z - here.z) : Infinity;
      level = Math.max(level, hornLevel(false, distance));
    }
    this.sound.horn(level);
  }

  /** Standard gamepad: RT/LT analog pedals, A or RB lane change (also the box), Y camera. */
  private pollGamepad(active: boolean): void {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads
      ? navigator.getGamepads() : null;
    const pad = pads ? Array.from(pads).find((p) => p && p.connected) : undefined;
    if (!pad) {
      this.gamepad.throttle = 0;
      this.gamepad.brake = false;
      this.gamepad.lane = false;
      this.gamepad.horn = false;
      this.gamepad.connected = false;
      this.gamepadPrev.clear();
      return;
    }
    const button = (i: number) => pad.buttons[i];
    const value = (i: number) => button(i)?.value ?? 0;
    const pressed = (i: number) => !!button(i)?.pressed;
    this.gamepad = {
      throttle: clamp(Math.max(value(PAD.RT), -pad.axes[1] > 0.15 ? -pad.axes[1] : 0), 0, 1),
      brake: value(PAD.LT) > 0.15,
      lane: pressed(PAD.A) || pressed(PAD.RB),
      horn: pressed(PAD.X),
      connected: true,
    };
    if (active) {
      if (pressed(PAD.Y) && !this.gamepadPrev.has(PAD.Y)) this.toggleCamera();
      if (pressed(PAD.START) && !this.gamepadPrev.has(PAD.START)) this.openMenu();
    }
    this.gamepadPrev = new Set<number>();
    for (let i = 0; i < pad.buttons.length; i++) if (pressed(i)) this.gamepadPrev.add(i);
  }

  private localInput(): CarInput {
    const input = this.localInputOneShot;
    const keyboardThrottle = this.keys.has('w') || this.keys.has('arrowup') ? 1 : 0;
    input.throttle = Math.max(
      this.pointerDown ? 1 : 0, keyboardThrottle, this.ui.throttleValue, this.gamepad.throttle,
    );
    input.brake = this.rightDown || this.keys.has('s') || this.keys.has('arrowdown') || this.gamepad.brake;
    input.laneChangeHeld = this.ui.laneChangeHeld || this.keys.has(' ')
      || this.keys.has('f') || this.gamepad.lane;
    input.horn = this.ui.hornHeld || this.keys.has('h') || this.gamepad.horn;
    this.ui.setDriverFeedback(input.throttle, input.laneChangeHeld, input.brake, input.horn);
    return input;
  }

  private collectInputs(dt: number, localActive = true): Map<number, CarInput> {
    const inputs = new Map<number, CarInput>();
    // The host's own car coasts while its driver is in a menu.
    inputs.set(0, localActive ? this.localInput() : emptyInput());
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
      );
    } else if (snap.session.phase !== 'finished') {
      this.resultShown = false;
    }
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
    const standings = [...snap.cars].sort((a, b) => a.position - b.position).map((c) => ({
      id: c.id, name: c.name, colorIndex: c.colorIndex,
      position: c.position, lap: c.lap, bestLap: c.bestLap, lastLap: c.lastLap,
      prefix: c.id === this.localId ? 'me' : 'other',
    }));
    const wk = snap.weekend;
    this.ui.updateHUD({
      mapName: this.map.name,
      theme: this.map.theme,
      session: snap.session,
      safety: snap.safety,
      speed: local?.speed ?? 0,
      maxSpeed: PHYSICS.maxSpeed,
      gamepadConnected: this.gamepad.connected,
      cornerLimit,
      lap: local?.lap ?? 0,
      totalLaps: snap.session.totalLaps,
      bestLap: local?.bestLap ?? 0,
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
      localName: this.profile.name,
      isHost: this.role === 'host',
      role: this.role,
      // No car of ours in a running race: we were benched at the grid.
      spectating: !local && (this.role !== 'guest' || this.carIdAssigned)
        && snap.session.type === 'race' && snap.session.phase !== 'idle' && snap.cars.length > 0,
      soundEnabled: this.sound.enabled,
      netStatus: this.role === 'host'
        ? `Host · ${this.peerCars.size} rival(s)`
        : this.role === 'guest' ? 'Connected' : 'Solo',
      cameraMode: this.cameraMode,
      testingCustom: !!this.testMap,
      nextLaneChange,
      jumpStart: local?.jumpStart ?? false,
      events: snap.events,
      standings,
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
  }

  // ---------- Input ----------

  private bindInput(): void {
    const canvas = this.canvas;
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.renderer.camera.zoomBy(e.deltaY);
    }, { passive: false });

    canvas.addEventListener('pointerdown', (e) => {
      this.sound.unlock();
      if (this.ui.hasOverlay || this.menuOpen) return;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* synthetic pointer events */ }
      if (e.button === 1) {
        this.panning = true;
        this.lastPointer = { x: e.clientX, y: e.clientY };
        e.preventDefault();
        return;
      }
      if (e.button === 2) { this.rightDown = true; return; }
      if (e.button !== 0) return;

      // Touch: one finger can still recover a deslotted car, but throttle comes
      // from the on-screen pedal. Two fingers control the overview camera.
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
      if (!touch) this.pointerDown = true;
    });

    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && this.touchPoints.has(e.pointerId)) {
        this.touchPoints.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this.gesture && this.touchPoints.size >= 2) {
          const next = this.gestureState();
          // Spreading fingers zooms in; use the distance ratio so the result
          // does not depend on how many pointermove events the phone emits.
          if (next.dist > 0 && this.gesture.dist > 0) {
            this.renderer.camera.zoomByScale(next.dist / this.gesture.dist);
          }
          this.renderer.camera.panBy(next.mx - this.gesture.mx, next.my - this.gesture.my);
          this.gesture = next;
          e.preventDefault();
          return;
        }
      }
      if (this.panning) {
        this.renderer.camera.panBy(e.clientX - this.lastPointer.x, e.clientY - this.lastPointer.y);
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
    window.addEventListener('blur', () => {
      this.pointerDown = false;
      this.rightDown = false;
      this.touchPoints.clear();
      this.gesture = null;
      this.keys.clear();
    });

    window.addEventListener('keydown', (e) => {
      // Typing in the name / editor fields must not drive the car or camera.
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      this.sound.unlock();
      const key = e.key.toLowerCase();
      if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown', ' '].includes(key)) e.preventDefault();
      this.keys.add(key);
      if (this.ui.hasOverlay || this.menuOpen) return;
      if (key === 'c') this.toggleCamera();
      // R readies up during a weekend practice or grid stage.
      if (key === 'r') this.handleAction('ready');
      if (key === 'escape') this.handleAction('open-menu');
      if (key === '+' || key === '=') this.renderer.camera.zoomByScale(1.25);
      if (key === '-' || key === '_') this.renderer.camera.zoomByScale(0.8);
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

  private toggleCamera(): void {
    this.cameraMode = this.renderer.camera.toggle();
  }

  private remoteInput(carId: number): CarInput {
    let input = this.remoteInputs.get(carId);
    if (!input) {
      input = emptyInput();
      this.remoteInputs.set(carId, input);
    }
    return input;
  }

  // ---------- Network ----------

  private setupNetwork(role: 'host' | 'guest', prefill: { invite?: string; room?: string } = {}): void {
    this.p2p?.close();
    this.role = role;
    this.peerCars.clear();
    this.peerProfiles.clear();
    this.hostName = '';
    this.carIdAssigned = false;
    this.remoteInputs.clear();
    this.localId = 0;
    this.p2p = new P2P({
      onMessage: (_peer, msg) => this.onNetMessage(_peer, msg),
      onConnected: (peer) => this.onPeerConnected(peer),
      onDisconnected: (peer) => this.onPeerDisconnected(peer),
      onLog: (text) => this.ui.setNetLog(text),
    });
    this.p2p.role = role;
    this.menuOpen = false;
    this.ui.hideMenu();
    this.loadMap(this.map);
    this.ui.showNetwork(role, this.peerNameList(), P2P.useStun, prefill);
  }

  private onPeerConnected(peerId: number): void {
    if (peerId > 0 && this.p2p) {
      this.p2p.send(peerId, { type: 'map', map: this.map });
      this.ui.setNetPeers(this.peerNameList());
      this.ui.toast(`Player ${peerId} connected`, 'good');
    } else if (peerId === -1 && this.p2p) {
      this.p2p.sendToHost({
        type: 'hello', name: this.profile.name,
        colorIndex: this.profile.colorIndex, design: this.profile.design,
      });
      this.ui.setNetLog('Connected to host — waiting for your car assignment.');
    }
  }

  private onPeerDisconnected(peerId: number): void {
    const carId = this.peerCars.get(peerId);
    const name = this.peerProfiles.get(peerId)?.name ?? `Player ${peerId}`;
    this.peerCars.delete(peerId);
    this.peerProfiles.delete(peerId);
    if (carId !== undefined) {
      this.remoteInputs.delete(carId);
      // Their car stays on the grid but no longer counts as a waiting human,
      // otherwise the weekend's READY gate could never complete.
      const car = this.race?.getCar(carId);
      if (car) car.robot = true;
    }
    this.ui.setNetPeers(this.peerNameList());
    this.ui.toast(`${name} left`, 'warn');
    this.ui.updateMenuPlayers(this.menuData());
  }

  private onNetMessage(peerId: number, msg: NetMessage): void {
    switch (msg.type) {
      case 'hello': {
        if (this.role !== 'host' || !this.p2p || this.peerCars.has(peerId)) return;
        const carId = this.nextCarId++;
        // Older clients send only a name; their paint follows the car number.
        const profile = sanitizeProfile({
          name: msg.name,
          colorIndex: msg.colorIndex ?? carId % CAR_COLORS.length,
          design: msg.design,
        });
        this.peerCars.set(peerId, carId);
        this.peerProfiles.set(peerId, profile);
        // A guest can arrive at any time: between sessions they take the next
        // grid slot, mid-session they roll out of their pit box.
        const live = this.race?.session.phase === 'running';
        this.race?.addCar(carId, profile.name, profile.colorIndex, false, profile.design);
        // Map first, then the welcome: loading the map resets the guest's
        // view, and the car id must survive that.
        this.p2p.send(peerId, { type: 'map', map: this.map });
        this.p2p.send(peerId, { type: 'welcome', carId, hostName: this.profile.name });
        this.ui.setNetPeers(this.peerNameList());
        this.ui.toast(
          live ? `${profile.name} joined mid-session — out of the pit lane` : `${profile.name} joined as car ${carId + 1}`,
          'good',
        );
        this.ui.updateMenuPlayers(this.menuData());
        break;
      }
      case 'profile': {
        // A guest changed name / paint / body in their menu.
        const carId = this.peerCars.get(peerId);
        if (carId === undefined) return;
        const profile = sanitizeProfile(msg);
        this.peerProfiles.set(peerId, profile);
        const car = this.race?.getCar(carId);
        if (car) {
          car.name = profile.name;
          car.colorIndex = profile.colorIndex;
          car.design = profile.design;
        }
        this.ui.setNetPeers(this.peerNameList());
        this.ui.updateMenuPlayers(this.menuData());
        break;
      }
      case 'welcome':
        if (this.role === 'guest') {
          this.localId = msg.carId;
          this.hostName = msg.hostName;
          this.carIdAssigned = true;
          this.ui.setNetLog(`You are racing as car ${msg.carId + 1}.`);
          this.ui.updateMenuPlayers(this.menuData());
        }
        break;
      case 'map':
        if (this.role === 'guest') { this.testMap = null; this.loadMap(msg.map); }
        break;
      case 'state':
        if (this.role === 'guest') {
          const at = performance.now();
          this.snapshot = msg.snapshot;
          this.netBuffer.push(msg.snapshot, at);
          // The newest visual for our own car also steers its prediction.
          if (this.carIdAssigned) {
            const own = msg.snapshot.cars.find((c) => c.id === this.localId);
            if (own) this.predictor.reconcile(own, this.track, at);
          }
          if (msg.snapshot.session.phase !== 'idle' && this.ui.hasOverlay) this.ui.closeModal();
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
    }
  }

  private leaveNetwork(): void {
    this.p2p?.close();
    this.p2p = null;
    this.role = 'solo';
    this.localId = 0;
    this.carIdAssigned = false;
    this.testMap = null;
    this.peerCars.clear();
    this.peerProfiles.clear();
    this.hostName = '';
    this.remoteInputs.clear();
    this.loadMap(this.map);
    this.ui.toast('Left the multiplayer session');
    this.openMenu();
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
      }
    }
    this.refreshMenu();
  }

  private openMenu(): void {
    this.menuOpen = true;
    this.ui.closeModal();
    this.ui.showMenu(this.menuData());
  }

  /** Host/solo: begin one of the classic single sessions. A manual start
   * always opts out of a running weekend. */
  private startSession(type: 'practice' | 'qualifying' | 'race'): void {
    if (this.role === 'guest') {
      this.ui.toast('Only the host can control the session', 'warn');
      return;
    }
    if (!this.race) return;
    this.testMap = null;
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
    if (!this.race) return;
    this.testMap = null;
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
    this.menuOpen = false;
    this.ui.hideMenu();
    this.ui.closeModal();
  }

  /** READY in a gated weekend stage. The host records it directly; a guest
   * sends it to the host, who owns the weekend state. */
  private toggleReady(): void {
    if (!this.snapshot?.weekend.active) return;
    if (this.role === 'guest') {
      const youReady = this.snapshot.weekend.readyCarIds.includes(this.localId);
      this.p2p?.sendToHost({ type: 'ready', ready: !youReady });
      return;
    }
    const youReady = this.race?.readyCarIds.includes(this.localId) ?? false;
    this.race?.setReady(this.localId, !youReady);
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

  private async handleAction(action: string, payload?: any): Promise<any> {
    // Menu buttons cover the canvas, so a mouse/touch-only player would never
    // otherwise trigger the user gesture needed to start Web Audio.
    this.sound.unlock();
    switch (action) {
      case 'quick':
        this.startSession('race');
        return;
      case 'weekend':
        this.startWeekend();
        return;
      case 'ready':
        this.toggleReady();
        return;
      case 'practice':
      case 'qualifying':
      case 'race':
        this.startSession(action);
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
        this.toggleCamera();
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
      case 'controls':
        this.ui.showControls(this.gamepad.connected);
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
      case 'join':
        this.setupNetwork('guest');
        return;
      case 'leave-net':
        this.leaveNetwork();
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
      case 'select-map': {
        const id = String(payload);
        const map = BUILTIN_MAPS.find((m) => m.id === id) ?? this.store.get(id);
        if (!map) return;
        if (this.role === 'guest') { this.ui.toast('The host chooses the circuit', 'warn'); return; }
        this.testMap = null;
        this.loadMap(map);
        this.ui.closeModal();
        this.refreshMenu();
        return;
      }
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
        this.loadMap(map);
        this.startSession('practice');
        // Kept after the session start (which clears any earlier test) so
        // the HUD can offer the way back into the editor.
        this.testMap = map;
        return;
      }
      case 'export-map': {
        const map = BUILTIN_MAPS.find((m) => m.id === payload) ?? this.store.get(String(payload));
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
