import { BUILTIN_MAPS } from '../track/builtinMaps';
import { MapStore } from '../track/MapStore';
import { TrackModel } from '../track/TrackModel';
import { readMapFile, downloadMap } from '../track/MapFormat';
import { RaceManager } from '../game/RaceManager';
import {
  clamp, emptyInput, CAR_COLORS, type CameraMode, type CarInput, type CarVisual,
  type Difficulty, type MapDefinition, type RaceSnapshot, type Vec2,
} from './types';
import { nearestTrackPosition, PHYSICS } from '../physics/CarPhysics';
import { GameRenderer } from '../render/GameRenderer';
import { codeToLink, inviteCodeFromLocation, P2P, type NetMessage } from '../net/P2P';
import { UI } from '../ui/UI';
import { AIDriver } from '../game/AIDriver';
import { SoundManager } from '../audio/SoundManager';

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
  private playerName = 'Player 1';
  private localId = 0;
  private snapshot: RaceSnapshot | null = null;

  private keys = new Set<string>();
  /** Polled once per frame: right trigger = throttle, A/RB = lane change. */
  private gamepad = { throttle: 0, brake: false, lane: false, connected: false };
  private gamepadPrev = new Set<number>();
  private pointerDown = false;
  private rightDown = false;
  private dragging = false;
  private panning = false;
  private lastPointer = { x: 0, y: 0 };
  private touchPoints = new Map<number, { x: number; y: number }>();
  private gesture: { dist: number; mx: number; my: number } | null = null;
  private dragWorld: Vec2 | null = null;
  private cameraMode: CameraMode = 'follow';

  private menuOpen = true;
  private resultShown = false;
  private lastFrame = 0;
  private lastBroadcast = 0;
  private lastInputSend = 0;
  private seq = 0;
  private nextCarId = 1;

  private peerCars = new Map<number, number>();
  private peerNames = new Map<number, string>();
  private remoteInputs = new Map<number, CarInput>();
  private aiDrivers = new Map<number, AIDriver>();
  private aiCount = 2;
  private safetyCarEnabled = localStorage.getItem('slotcar.safetycar') === 'on';
  private difficulty: Difficulty = 'medium';
  private sound = new SoundManager();
  private lastCountdownBeep = -1;
  private lastEventId = 0;
  private wasSafetyActive = false;

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.canvas = canvas;
    this.playerName = localStorage.getItem('slotcar.name') || 'Player 1';
    this.renderer = new GameRenderer(canvas);
    this.ui = new UI(uiRoot, (action, payload) => this.handleAction(action, payload));
    this.track = new TrackModel(this.map);
    this.renderer.loadTrack(this.track);
    this.createAuthority();
    this.bindInput();
    window.addEventListener('resize', () => this.renderer.resize());
    this.ui.showMenu(this.menuData());
    // Opening a shared invite link joins the race by itself: the guest modal
    // appears with the invite pre-filled and the reply generated automatically.
    const linkedInvite = inviteCodeFromLocation();
    if (linkedInvite) this.setupNetwork('guest', linkedInvite);
    if (import.meta.env.DEV) (window as any).__game = this;
    requestAnimationFrame(this.frame);
  }

  // ---------- Setup ----------

  private createAuthority(): void {
    this.race = new RaceManager(this.track);
    this.race.setSafetyCarEnabled(this.safetyCarEnabled);
    this.race.addCar(0, this.playerName, 0);
    for (const [peerId, carId] of this.peerCars) {
      this.race.addCar(carId, this.peerNames.get(peerId) ?? `Player ${carId}`, carId % CAR_COLORS.length);
    }
    this.nextCarId = Math.max(0, ...this.peerCars.values()) + 1;

    this.aiDrivers.clear();
    if (this.role !== 'guest') {
      for (let i = 0; i < this.aiCount; i++) {
        const id = AI_BASE + i;
        this.race.addCar(id, `AI ${i + 1}`, id % CAR_COLORS.length);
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
    this.resultShown = false;
    if (this.role !== 'guest' && this.p2p) this.p2p.send(null, { type: 'map', map });
  }

  private menuData() {
    return {
      maps: BUILTIN_MAPS,
      customMaps: this.store.list(),
      activeMapId: this.map.id,
      playerName: this.playerName,
      netStatus: this.role === 'host' ? 'Hosting' : this.role === 'guest' ? 'Connected' : 'Offline',
      peerCount: this.peerCars.size,
      isMultiplayer: this.role !== 'solo',
      aiCount: this.aiCount,
      difficulty: this.difficulty,
      soundEnabled: this.sound.enabled,
      safetyCarEnabled: this.safetyCarEnabled,
    };
  }

  private refreshMenu(): void {
    if (this.menuOpen) this.ui.showMenu(this.menuData());
  }

  // ---------- Main loop ----------

  private frame = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    const active = !this.menuOpen && !this.ui.hasOverlay && !this.ui.isRotationLocked;
    this.pollGamepad(active);

    if (active && this.role !== 'guest' && this.race) {
      const inputs = this.collectInputs(dt);
      this.race.update(dt, inputs);
      for (const input of inputs.values()) input.pitToggle = false;
      this.localInputOneShot.pitToggle = false;
      this.snapshot = this.race.snapshot();
      if (this.p2p && now - this.lastBroadcast > 50) {
        this.p2p.send(null, { type: 'state', snapshot: this.snapshot });
        this.lastBroadcast = now;
      }
      this.playSessionSounds(this.snapshot);
    }

    if (active && this.role === 'guest' && this.p2p && now - this.lastInputSend > 50) {
      const input = this.localInput();
      this.p2p.sendToHost({
        type: 'input', seq: ++this.seq, throttle: input.throttle,
        brake: input.brake, laneChangeHeld: input.laneChangeHeld,
      });
      this.lastInputSend = now;
    }

    const local = this.snapshot ? this.localCar(this.snapshot) : undefined;
    this.sound.update(
      local?.speed ?? 0,
      local ? this.localInput().throttle : 0,
      local?.slide ?? 0,
      this.snapshot?.safety.active ?? false,
      local?.gripLoad ?? 0,
    );

    if (this.snapshot) {
      if (this.role === 'guest') this.playSessionSounds(this.snapshot);
      this.checkResults(this.snapshot);
      this.updateHUD(this.snapshot);
      this.renderer.update(dt, this.snapshot.cars, this.localId, this.cameraMode, this.snapshot.safety);
    } else {
      this.renderer.update(dt, [], this.localId, this.cameraMode);
    }
    this.renderer.render();
    requestAnimationFrame(this.frame);
  };

  private localInputOneShot: CarInput = emptyInput();

  /** Standard gamepad: RT/LT analog pedals, A or RB lane change (also the box), Y camera. */
  private pollGamepad(active: boolean): void {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads
      ? navigator.getGamepads() : null;
    const pad = pads ? Array.from(pads).find((p) => p && p.connected) : undefined;
    if (!pad) {
      this.gamepad.throttle = 0;
      this.gamepad.brake = false;
      this.gamepad.lane = false;
      this.gamepad.connected = false;
      this.gamepadPrev.clear();
      return;
    }
    const button = (i: number) => pad.buttons[i];
    const value = (i: number) => button(i)?.value ?? 0;
    const pressed = (i: number) => !!button(i)?.pressed;
    this.gamepad = {
      throttle: clamp(Math.max(value(7), -pad.axes[1] > 0.15 ? -pad.axes[1] : 0), 0, 1),
      brake: value(6) > 0.15,
      lane: pressed(0) || pressed(5),
      connected: true,
    };
    if (active) {
      if (pressed(3) && !this.gamepadPrev.has(3)) this.toggleCamera();
      if (pressed(9) && !this.gamepadPrev.has(9)) this.openMenu();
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
    input.dragActive = this.dragging;
    input.recoverAt = this.dragging ? this.dragWorld : null;
    this.ui.setDriverFeedback(input.throttle, input.laneChangeHeld, input.brake);
    return input;
  }

  private collectInputs(dt: number): Map<number, CarInput> {
    const inputs = new Map<number, CarInput>();
    inputs.set(0, this.localInput());
    for (const [id, input] of this.remoteInputs) inputs.set(id, input);
    if (this.race) {
      for (const [id, driver] of this.aiDrivers) {
        const car = this.race.getCar(id);
        if (car) inputs.set(id, driver.update(car, this.track, this.race.cars, dt));
      }
    }
    return inputs;
  }

  private playSessionSounds(snap: RaceSnapshot): void {
    const session = snap.session;
    if (session.phase === 'countdown') {
      const n = Math.ceil(session.countdown);
      if (n !== this.lastCountdownBeep && n > 0) {
        this.lastCountdownBeep = n;
        this.sound.play('countdown');
      }
    } else if (session.phase === 'running') {
      if (this.lastCountdownBeep > 0) {
        this.lastCountdownBeep = 0;
        this.sound.play('go');
      }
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
      if (snap.safety.active && !this.wasSafetyActive) this.sound.play('penalty');
      this.wasSafetyActive = snap.safety.active;
    }
  }

  private localCar(snap?: RaceSnapshot): CarVisual | undefined {
    return (snap ?? this.snapshot)?.cars.find((c) => c.id === this.localId);
  }

  private checkResults(snap: RaceSnapshot): void {
    if (snap.session.phase === 'finished' && !this.resultShown && !this.menuOpen) {
      this.resultShown = true;
      this.ui.showResults(snap.session.results, snap.session.type, this.localId);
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
      localName: this.playerName,
      isHost: this.role === 'host',
      soundEnabled: this.sound.enabled,
      netStatus: this.role === 'host'
        ? `Host · ${this.peerCars.size} rival(s)`
        : this.role === 'guest' ? 'Connected' : 'Solo',
      cameraMode: this.cameraMode,
      nextLaneChange,
      events: snap.events,
      standings,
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
          this.dragging = false;
          this.panning = false;
          this.gesture = this.gestureState();
          e.preventDefault();
          return;
        }
      }
      const picked = this.renderer.pickCar(e.clientX, e.clientY, this.snapshot?.cars ?? []);
      const local = this.localCar();
      if (picked === this.localId && local?.deslotted) {
        this.dragging = true;
        this.dragWorld = this.renderer.screenToWorld(e.clientX, e.clientY);
        this.sendDrag(true);
      } else if (!touch) {
        this.pointerDown = true;
      }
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
      if (!this.dragging) return;
      this.dragWorld = this.renderer.screenToWorld(e.clientX, e.clientY);
      this.sendDrag(true);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerType === 'touch') {
        this.touchPoints.delete(e.pointerId);
        if (this.touchPoints.size < 2) this.gesture = null;
      }
      if (this.dragging) {
        this.dragging = false;
        if (this.dragWorld) this.recoverLocal(this.dragWorld);
        this.sendDrag(false);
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
      this.dragging = false;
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
      if (key === 'r') this.reslot();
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
    this.cameraMode = this.cameraMode === 'overview' ? 'follow' : 'overview';
  }

  /** One-tap reslot: snap the deslotted car to the nearest rail with a penalty. */
  private reslot(): void {
    const car = this.localCar();
    if (!car?.deslotted) return;
    if (this.role === 'guest') {
      this.p2p?.sendToHost({
        type: 'recover', carId: this.localId, pos: nearestTrackPosition(this.track, car.world),
      });
      return;
    }
    if (this.race?.reslotCar(this.localId)) {
      this.snapshot = this.race.snapshot();
      this.ui.toast('Car reslotted — back on track (+3s)', 'good');
    }
  }

  private sendDrag(active: boolean): void {
    if (this.role !== 'guest' || !this.p2p) return;
    this.p2p.sendToHost({
      type: 'drag', seq: ++this.seq, active,
      carId: this.localId, pos: active ? this.dragWorld : null,
    });
  }

  private recoverLocal(pos: Vec2): void {
    if (this.role === 'guest') {
      this.p2p?.sendToHost({ type: 'recover', carId: this.localId, pos });
    } else if (this.race) {
      this.race.recoverCar(this.localId, pos);
      this.snapshot = this.race.snapshot();
    }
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

  private setupNetwork(role: 'host' | 'guest', prefillInvite?: string): void {
    this.p2p?.close();
    this.role = role;
    this.peerCars.clear();
    this.peerNames.clear();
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
    this.ui.showNetwork(role, [...this.peerNames.values()], P2P.useStun, prefillInvite);
  }

  private onPeerConnected(peerId: number): void {
    if (peerId > 0 && this.p2p) {
      this.p2p.send(peerId, { type: 'map', map: this.map });
      this.ui.setNetPeers([...this.peerNames.values()]);
      this.ui.toast(`Player ${peerId} connected`, 'good');
    } else if (peerId === -1 && this.p2p) {
      this.p2p.sendToHost({ type: 'hello', name: this.playerName });
      this.ui.setNetLog('Connected to host — waiting for your car assignment.');
    }
  }

  private onPeerDisconnected(peerId: number): void {
    const carId = this.peerCars.get(peerId);
    this.peerCars.delete(peerId);
    this.peerNames.delete(peerId);
    if (carId !== undefined) this.remoteInputs.delete(carId);
    this.ui.setNetPeers([...this.peerNames.values()]);
    this.ui.toast(`Player ${peerId} left`, 'warn');
  }

  private onNetMessage(peerId: number, msg: NetMessage): void {
    switch (msg.type) {
      case 'hello': {
        if (this.role !== 'host' || !this.p2p || this.peerCars.has(peerId)) return;
        const carId = this.nextCarId++;
        this.peerCars.set(peerId, carId);
        this.peerNames.set(peerId, msg.name);
        this.race?.addCar(carId, msg.name, carId % CAR_COLORS.length);
        this.p2p.send(peerId, { type: 'welcome', carId, hostName: this.playerName });
        this.p2p.send(peerId, { type: 'map', map: this.map });
        this.ui.setNetPeers([...this.peerNames.values()]);
        this.ui.toast(`${msg.name} joined as car ${carId + 1}`, 'good');
        break;
      }
      case 'welcome':
        if (this.role === 'guest') {
          this.localId = msg.carId;
          this.ui.setNetLog(`You are racing as car ${msg.carId + 1}.`);
        }
        break;
      case 'map':
        if (this.role === 'guest') this.loadMap(msg.map);
        break;
      case 'state':
        if (this.role === 'guest') {
          this.snapshot = msg.snapshot;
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
        break;
      }
      case 'lane':
        break;
      case 'pit': {
        const carId = this.peerCars.get(peerId);
        if (carId === undefined) return;
        this.remoteInput(carId).pitToggle = true;
        break;
      }
      case 'drag': {
        const carId = this.peerCars.get(peerId);
        if (carId === undefined || msg.carId !== carId) return;
        const input = this.remoteInput(carId);
        input.dragActive = msg.active;
        input.recoverAt = msg.active ? msg.pos : null;
        break;
      }
      case 'recover': {
        const carId = this.peerCars.get(peerId);
        if (carId !== undefined && carId === msg.carId) this.race?.recoverCar(carId, msg.pos);
        break;
      }
      case 'chat':
        this.ui.toast(msg.text);
        break;
      case 'command':
        break;
    }
  }

  private leaveNetwork(): void {
    this.p2p?.close();
    this.p2p = null;
    this.role = 'solo';
    this.localId = 0;
    this.peerCars.clear();
    this.peerNames.clear();
    this.remoteInputs.clear();
    this.loadMap(this.map);
    this.ui.toast('Left the multiplayer session');
    this.openMenu();
  }

  // ---------- UI actions ----------

  private openMenu(): void {
    this.menuOpen = true;
    this.ui.closeModal();
    this.ui.showMenu(this.menuData());
  }

  private startSession(type: 'practice' | 'qualifying' | 'race'): void {
    if (this.role === 'guest') {
      this.ui.toast('Only the host can control the session', 'warn');
      return;
    }
    if (!this.race) return;
    this.race.startSession(type);
    // A fresh session restarts event ids at 1; reset the sound cursor so its
    // first countdown and events are not swallowed by the previous session.
    this.lastEventId = 0;
    this.lastCountdownBeep = -1;
    this.wasSafetyActive = false;
    this.menuOpen = false;
    this.ui.hideMenu();
    this.ui.closeModal();
  }

  private async handleAction(action: string, payload?: any): Promise<any> {
    // Menu buttons cover the canvas, so a mouse/touch-only player would never
    // otherwise trigger the user gesture needed to start Web Audio.
    this.sound.unlock();
    switch (action) {
      case 'quick':
        this.startSession('race');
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
      case 'reslot':
        this.reslot();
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
        this.playerName = String(payload || 'Player').slice(0, 18);
        localStorage.setItem('slotcar.name', this.playerName);
        if (this.race) {
          const car = this.race.getCar(0);
          if (car) car.name = this.playerName;
        }
        this.refreshMenu();
        return;
      case 'select-map': {
        const id = String(payload);
        const map = BUILTIN_MAPS.find((m) => m.id === id) ?? this.store.get(id);
        if (!map) return;
        if (this.role === 'guest') { this.ui.toast('The host chooses the circuit', 'warn'); return; }
        this.loadMap(map);
        this.ui.closeModal();
        this.refreshMenu();
        return;
      }
      case 'open-editor':
      case 'editor':
        this.ui.showEditor(undefined);
        return;
      case 'edit-map': {
        const map = this.store.get(String(payload));
        if (map) this.ui.showEditor(map);
        return;
      }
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
      case 'chat':
        this.p2p?.send(null, { type: 'chat', text: String(payload) });
        return;
      default:
        console.warn('Unknown UI action', action);
    }
  }
}
