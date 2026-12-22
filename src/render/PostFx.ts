import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

/**
 * Bloom for the dusk and night circuits. Only light brighter than white
 * glows: lamps, neon and lit signs are given colours above 1, while painted
 * lines and white bodywork stay crisp.
 */
export class PostFx {
  private composer: EffectComposer;
  private scenePass: RenderPass;
  private bloom: UnrealBloomPass;
  private target: THREE.WebGLRenderTarget;

  constructor(private renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, antialias: boolean) {
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: antialias ? 4 : 0 });
    this.composer = new EffectComposer(renderer, this.target);
    this.scenePass = new RenderPass(scene, camera);
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.5, 0.55, 1.02);
    this.composer.addPass(this.scenePass);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  setSize(width: number, height: number): void {
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(width, height);
  }

  render(camera: THREE.Camera, strength: number): void {
    this.scenePass.camera = camera;
    this.bloom.strength = strength;
    this.composer.render();
  }

  dispose(): void {
    for (const pass of this.composer.passes) pass.dispose();
    this.composer.dispose();
    this.target.dispose();
  }
}
