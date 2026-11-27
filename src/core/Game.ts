import { BUILTIN_MAPS } from '../track/builtinMaps';
import { MapStore } from '../track/MapStore';
import { TrackModel } from '../track/TrackModel';
import { readMapFile, downloadMap } from '../track/MapFormat';
import { RaceManager } from '../game/RaceManager';
import { emptyInput, CAR_COLORS, type CameraMode, type CarInput, type CarVisual, type MapDefinition, type RaceSnapshot, type Vec2 } from './types';
import { GameRenderer } from '../render/GameRenderer';
import { P2P, type NetMessage } from '../net/P2P';
import { UI } from '../ui/UI';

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
  private pointerDown = false;
  private rightDown = false;
  private dragging = false;
  private panning = false;
  private lastPointer = { x: 0, y: 0 };
  private dragWorld: Vec2 | null = null;
  private cameraMode: CameraMode = 'overview';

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
    if (import.meta.env.DEV) (window as any).__game = this;
    requestAnimationFrame(this.frame);
  }

  // ---------- Setup ----------

  private createAuthority(): void {
    this.race = new RaceManager(this.track);
    this.race.addCar(0, this.playerName, 0);
    for (const [peerId, carId] of this.peerCars) {
      this.race.addCar(carId, this.peerNames.get(peerId) ?? `Player ${carId}`, carId % CAR_COLORS.length);
    }
    this.nextCarId = Math.max(0, ...this.peerCars.values()) + 1;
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
    };
  }

  private refreshMenu(): void {
    if (this.menuOpen) this.ui.showMenu(this.menuData());
  }

  // ---------- Main loop ----------

  private frame = (now: number): void => {
    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrame) / 1000));
    this.lastFrame = now;
    const active = !this.menuOpen && !this.ui.hasOverlay;

    if (active && this.role !== 'guest' && this.race) {
      const inputs = this.collectInputs();
      this.race.update(dt, inputs);
      for (const input of inputs.values()) {
        input.laneDelta = 0;
        input.pitToggle = false;
      }
      this.localInputOneShot.laneDelta = 0;
      this.localInputOneShot.pitToggle = false;
      this.snapshot = this.race.snapshot();
      if (this.p2p && now - this.lastBroadcast > 50) {
        this.p2p.send(null, { type: 'state', snapshot: this.snapshot });
        this.lastBroadcast = now;
      }
    }

    if (active && this.role === 'guest' && this.p2p && now - this.lastInputSend > 50) {
      const input = this.localInput();
      this.p2p.sendToHost({ type: 'input', seq: ++this.seq, throttle: input.throttle, brake: input.brake });
      this.lastInputSend = now;
    }

    if (this.snapshot) {
      this.checkResults(this.snapshot);
      this.updateHUD(this.snapshot);
      this.renderer.update(dt, this.snapshot.cars, this.localId, this.cameraMode);
    } else {
      this.renderer.update(dt, [], this.localId, this.cameraMode);
    }
    this.renderer.render();
    requestAnimationFrame(this.frame);
  };

  private localInputOneShot: CarInput = emptyInput();

  private localInput(): CarInput {
    const input = this.localInputOneShot;
    input.throttle = this.pointerDown || this.keys.has('w') || this.keys.has('arrowup');
    input.brake = this.rightDown || this.keys.has('s') || this.keys.has('arrowdown');
    input.dragActive = this.dragging;
    input.recoverAt = this.dragging ? this.dragWorld : null;
    return input;
  }

  private collectInputs(): Map<number, CarInput> {
    const inputs = new Map<number, CarInput>();
    inputs.set(0, this.localInput());
    for (const [id, input] of this.remoteInputs) inputs.set(id, input);
    return inputs;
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
    const standings = [...snap.cars].sort((a, b) => a.position - b.position).map((c) => ({
      id: c.id, name: c.name, colorIndex: c.colorIndex,
      position: c.position, lap: c.lap, prefix: c.id === this.localId ? 'me' : 'other',
    }));
    this.ui.updateHUD({
      mapName: this.map.name,
      theme: this.map.theme,
      session: snap.session,
      safety: snap.safety,
      speed: local?.speed ?? 0,
      maxSpeed: 48,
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
      localName: this.playerName,
      isHost: this.role === 'host',
      cameraMode: this.cameraMode,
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
      const picked = this.renderer.pickCar(e.clientX, e.clientY, this.snapshot?.cars ?? []);
      const local = this.localCar();
      if (picked === this.localId && local?.deslotted) {
        this.dragging = true;
        this.dragWorld = this.renderer.screenToWorld(e.clientX, e.clientY);
        this.sendDrag(true);
      } else {
        this.pointerDown = true;
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (this.panning) {
        this.renderer.camera.panBy(e.clientX - this.lastPointer.x, e.clientY - this.lastPointer.y);
        this.lastPointer = { x: e.clientX, y: e.clientY };
      }
      if (!this.dragging) return;
      this.dragWorld = this.renderer.screenToWorld(e.clientX, e.clientY);
      this.sendDrag(true);
    });

    const release = (e: PointerEvent) => {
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
      this.keys.clear();
    });

    window.addEventListener('keydown', (e) => {
      const key = e.key.toLowerCase();
      if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown', ' '].includes(key)) e.preventDefault();
      this.keys.add(key);
      if (this.ui.hasOverlay || this.menuOpen) return;
      if (key === 'c') this.toggleCamera();
      if (key === 'escape') this.handleAction('open-menu');
      if (key === 'a' || key === 'arrowleft') this.requestLane(-1);
      if (key === 'd' || key === 'arrowright') this.requestLane(1);
      if (key === 'p') this.requestPit();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
  }

  private toggleCamera(): void {
    this.cameraMode = this.cameraMode === 'overview' ? 'follow' : 'overview';
  }

  private requestLane(delta: number): void {
    if (this.role === 'guest') this.p2p?.sendToHost({ type: 'lane', seq: ++this.seq, delta });
    else this.localInputOneShot.laneDelta += delta;
  }

  private requestPit(): void {
    if (this.role === 'guest') this.p2p?.sendToHost({ type: 'pit', seq: ++this.seq });
    else this.localInputOneShot.pitToggle = true;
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

  private setupNetwork(role: 'host' | 'guest'): void {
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
    this.ui.showNetwork(role, [...this.peerNames.values()], P2P.useStun);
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
        break;
      }
      case 'lane': {
        const carId = this.peerCars.get(peerId);
        if (carId === undefined) return;
        this.remoteInput(carId).laneDelta += msg.delta;
        break;
      }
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
    this.menuOpen = false;
    this.ui.hideMenu();
    this.ui.closeModal();
  }

  private async handleAction(action: string, payload?: any): Promise<any> {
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
        this.race?.triggerSafetyCar('Manual deployment');
        return;
      case 'camera':
        this.toggleCamera();
        return;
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
      case 'host-invite':
        return this.p2p?.createInvite() ?? '';
      case 'host-accept':
        await this.p2p?.acceptAnswer(String(payload));
        return;
      case 'guest-answer':
        return this.p2p?.answerInvite(String(payload)) ?? '';
      case 'chat':
        this.p2p?.send(null, { type: 'chat', text: String(payload) });
        return;
      default:
        console.warn('Unknown UI action', action);
    }
  }
}
