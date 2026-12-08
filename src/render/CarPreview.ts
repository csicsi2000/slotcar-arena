import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { CarRenderer } from './CarRenderer';
import { cosmeticsKey, type Cosmetics } from '../core/Cosmetics';

/**
 * The garage turntable in the menu: the player's own car, built by the same
 * code the race uses, turning slowly under studio light. Drag to spin it.
 *
 * One instance lives for the whole game. The menu is rebuilt on every
 * change, so the canvas is simply re-attached to the new slot; the render
 * loop runs only while the canvas is on the page.
 */
export class CarPreview {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 16 / 10, 0.1, 100);
  private turntable = new THREE.Group();
  private builder = new CarRenderer();
  private model: { group: THREE.Group; dispose(): void } | null = null;
  private key = '';
  private angle = -0.7;
  private spin = 0.35;
  private dragging = false;
  private lastX = 0;
  private lastTime = 0;
  private frame = 0;

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'car-preview-canvas';
    this.camera.position.set(0, 2.7, 8.9);
    this.camera.lookAt(0, 0.55, 0);
    this.scene.add(this.turntable);

    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(4, 7, 5);
    const rim = new THREE.DirectionalLight(0x7fdcff, 1.4);
    rim.position.set(-5, 3, -4);
    this.scene.add(key, rim, new THREE.HemisphereLight(0xcfe6ff, 0x1a1f2b, 0.6));

    // A dark disc for the car to stand on, with a soft cyan rim.
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(3.1, 64),
      new THREE.MeshStandardMaterial({ color: 0x141a26, roughness: 0.55, metalness: 0.3 }),
    );
    floor.rotation.x = -Math.PI / 2;
    const edge = new THREE.Mesh(
      new THREE.RingGeometry(3.02, 3.12, 64),
      new THREE.MeshBasicMaterial({ color: 0x2ee6ff, transparent: true, opacity: 0.55 }),
    );
    edge.rotation.x = -Math.PI / 2;
    edge.position.y = 0.005;
    this.scene.add(floor, edge);

    this.canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      this.lastX = e.clientX;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.angle += (e.clientX - this.lastX) * 0.012;
      this.lastX = e.clientX;
    });
    const release = () => { this.dragging = false; };
    this.canvas.addEventListener('pointerup', release);
    this.canvas.addEventListener('pointercancel', release);
  }

  /** Put the canvas into `slot` and show this car. */
  attach(slot: HTMLElement, colorIndex: number, design: number, cosmetics?: Cosmetics): void {
    slot.appendChild(this.canvas);
    if (!this.renderer) this.createRenderer();
    const key = `${colorIndex}|${design}|${cosmeticsKey(cosmetics)}`;
    if (key !== this.key) {
      this.key = key;
      this.model?.group.removeFromParent();
      this.model?.dispose();
      this.model = this.builder.buildModel(colorIndex, design, cosmetics);
      this.turntable.add(this.model.group);
    }
    if (!this.frame) {
      this.lastTime = performance.now();
      this.frame = requestAnimationFrame(this.tick);
    }
  }

  private createRenderer(): void {
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
    } catch {
      return; // No WebGL: the slot keeps its plain background.
    }
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
  }

  private tick = (now: number): void => {
    // Stop when the menu (and with it the canvas) has left the page.
    if (!this.canvas.isConnected || !this.renderer) {
      this.frame = 0;
      return;
    }
    const dt = Math.min(0.1, (now - this.lastTime) / 1000);
    this.lastTime = now;
    if (!this.dragging) this.angle += this.spin * dt;
    this.turntable.rotation.y = this.angle;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w > 0 && h > 0) {
      const size = this.renderer.getSize(new THREE.Vector2());
      if (size.x !== w || size.y !== h) {
        this.renderer.setSize(w, h, false);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
      }
      this.renderer.render(this.scene, this.camera);
    }
    this.frame = requestAnimationFrame(this.tick);
  };
}
