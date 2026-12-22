import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { gripRumble, gripZone, paceOf } from '../src/core/Feel';
import { HIT_STOP, RaceSense } from '../src/core/RaceSense';
import { defaultSettings, sanitizeSettings } from '../src/core/Settings';
import { dopplerFactor, rivalLevel, type RivalSound } from '../src/audio/SoundManager';
import { handPose } from '../src/render/MarshalHand';
import { SkidMarks } from '../src/render/SkidMarks';
import { Debris } from '../src/render/Debris';
import { CameraController } from '../src/render/CameraController';
import { PHYSICS } from '../src/physics/CarPhysics';
import { jointCount, jointsCrossed } from '../src/track/joints';
import type { CarVisual } from '../src/core/types';
import { makeTrack } from './helpers';

const visual = (over: Partial<CarVisual> = {}): CarVisual => ({
  id: 0, name: 'Me', colorIndex: 0, s: 10, lateral: 0, speed: 30, inPit: false, deslotted: false,
  world: { x: 0, z: 0 }, worldY: 0, falling: false, worldAngle: 0, gripLoad: 0.5, slide: 0, position: 1, lap: 1,
  ...over,
} as CarVisual);

function sense() {
  const log: string[] = [];
  let rivals: RivalSound[] = [];
  const sound = {
    setRivals: (r: RivalSound[]) => { rivals = r; }, crowd: () => {}, cheer: () => log.push('cheer'),
    joint: () => log.push('joint'), play: (n: string) => log.push(n),
  };
  const input = { rumble: (_p: number, level: number) => { if (level > 0.02) log.push('rumble'); } };
  return { s: new RaceSense(sound as never, input as never), log, rivals: () => rivals };
}

describe('feel curves', () => {
  it('opens the lens smoothly from a standstill to flat out', () => {
    expect(paceOf(0, 60)).toBe(0);
    expect(paceOf(60, 60)).toBe(1);
    expect(paceOf(90, 60)).toBe(1);
    expect(paceOf(30, 60)).toBeCloseTo(0.5);
  });

  it('shakes the pad only once the tyres work, harder in a slide', () => {
    expect(gripRumble(0.5, 0, 30)).toBe(0);
    expect(gripRumble(1.2, 0, 2)).toBe(0);
    expect(gripRumble(1.05, 0, 30)).toBeGreaterThan(0.2);
    expect(gripRumble(1.3, 0.6, 30)).toBeGreaterThan(gripRumble(1.05, 0, 30));
  });

  it('names the grip zones in order', () => {
    const { slideRatio, deslotRatio } = PHYSICS;
    const zones = [0.3, 0.95, slideRatio + 0.05, deslotRatio].map((g) => gripZone(g, slideRatio, deslotRatio));
    expect(zones).toEqual(['easy', 'sweet', 'slide', 'danger']);
  });
});

describe('RaceSense', () => {
  it('holds a crash for a moment and then runs at full speed again', () => {
    const { s } = sense();
    expect(s.scale(1 / 60)).toBeCloseTo(1 / 60);
    s.hitStop();
    let real = 0;
    let sim = 0;
    while (real < HIT_STOP) { sim += s.scale(1 / 60); real += 1 / 60; }
    expect(sim).toBeLessThan(real * 0.35);
    expect(s.scale(1 / 60)).toBeCloseTo(1 / 60);
  });

  it('sounds a crash once, on the frame the car leaves its slot', () => {
    const track = makeTrack();
    const { s, log } = sense();
    s.update(1 / 60, visual(), [], track);
    for (let i = 0; i < 5; i++) s.update(1 / 60, visual({ deslotted: true }), [], track);
    expect(log.filter((l) => l === 'crash')).toHaveLength(1);
  });

  it('hears a rival closing in, on the correct side', () => {
    const track = makeTrack();
    const { s, rivals } = sense();
    const own = visual({ s: 40, lateral: 0 });
    for (let i = 0; i < 20; i++) {
      s.update(1 / 60, own, [own, visual({ id: 1, s: 20 + i * 0.5, lateral: -1.5 })], track);
    }
    expect(rivals()).toHaveLength(1);
    expect(rivals()[0].approach).toBeGreaterThan(10);
    // -lateral is the driver's right.
    s.update(1 / 60, own, [visual({ id: 1, s: 40, lateral: -4 })], track);
    expect(rivals()[0].pan).toBeGreaterThan(0.8);
  });
});

describe('passing cars', () => {
  it('fades with distance and is gone far away', () => {
    expect(rivalLevel(2)).toBeGreaterThan(rivalLevel(20));
    expect(rivalLevel(95)).toBe(0);
    expect(rivalLevel(Infinity)).toBe(0);
  });

  it('is higher coming closer and lower going away', () => {
    expect(dopplerFactor(30)).toBeGreaterThan(1);
    expect(dopplerFactor(0)).toBe(1);
    expect(dopplerFactor(-30)).toBeLessThan(1);
    expect(dopplerFactor(1e6)).toBeLessThanOrEqual(1.4);
  });
});

describe('track joints', () => {
  it('ticks once per piece over a whole lap, also across the line', () => {
    const length = 503;
    let ticks = 0;
    for (let s = 0; s < length; s += 0.5) ticks += jointsCrossed(length, s, (s + 0.5) % length);
    expect(ticks).toBe(jointCount(length));
  });

  it('ignores a jump', () => {
    expect(jointsCrossed(500, 100, 300)).toBe(0);
  });
});

describe('marshal hand', () => {
  it('has the car by the reslot and is gone soon after', () => {
    expect(handPose(0, -1).visible).toBe(false);
    expect(handPose(PHYSICS.autoReslotDelay - 0.05, -1).car).toBeGreaterThan(1);
    expect(handPose(0, 0.2).car).toBe(0);
    expect(handPose(0, 0.4).visible).toBe(false);
  });
});

describe('skid marks and debris', () => {
  it('lays rubber while sliding, wears out in place and clears', () => {
    const track = makeTrack();
    const marks = new SkidMarks();
    const lap = () => {
      for (let s = 20; s < 30; s += 0.4) marks.mark(0, track, s, 0, 0, 1);
      marks.lift(0);
    };
    lap();
    const once = marks.count;
    expect(once).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) lap();
    expect(marks.count).toBeLessThanOrEqual(once * 4);
    marks.clear();
    expect(marks.count).toBe(0);
    marks.dispose();
  });

  it('throws a handful of parts that settle on the ground', () => {
    const debris = new Debris();
    debris.burst(0, 0, 0, 10, 0, 0xff0000, 12);
    for (let i = 0; i < 120; i++) debris.update(1 / 60);
    const m = new THREE.Matrix4();
    const p = new THREE.Vector3();
    for (let i = 0; i < debris.mesh.count; i++) {
      debris.mesh.getMatrixAt(i, m);
      p.setFromMatrixPosition(m);
      expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
      expect(Math.abs(p.y)).toBeLessThan(6);
    }
    debris.dispose();
  });
});

describe('dynamic follow camera', () => {
  const settle = (cam: CameraController, v: CarVisual, sec = 6) => { for (let i = 0; i < sec * 60; i++) cam.update(1 / 60, v); };
  const make = () => {
    const cam = new CameraController(16 / 9);
    cam.setTrack(makeTrack());
    cam.setMode('follow');
    return cam;
  };

  it('widens with speed, and not with reduced motion', () => {
    const slow = make(); settle(slow, visual({ speed: 0 }));
    const fast = make(); settle(fast, visual({ speed: PHYSICS.maxSpeed }));
    const calm = make(); calm.motion = false; settle(calm, visual({ speed: PHYSICS.maxSpeed }));
    expect(fast.camera.fov).toBeGreaterThan(slow.camera.fov + 6);
    expect(calm.camera.fov).toBeCloseTo(slow.camera.fov, 1);
  });

  it('shakes without drifting off its path', () => {
    const a = make(); settle(a, visual());
    const b = make(); settle(b, visual());
    b.shake(1);
    b.update(1 / 60, visual()); a.update(1 / 60, visual());
    expect(b.camera.position.distanceTo(a.camera.position)).toBeGreaterThan(0);
    settle(a, visual(), 2); settle(b, visual(), 2);
    expect(b.camera.position.distanceTo(a.camera.position)).toBeLessThan(1e-3);
  });

  it('keeps a spinning, tumbling car in front of the lens', () => {
    const cam = make();
    settle(cam, visual());
    const at = makeTrack().pointAt(10, 0);
    for (let i = 0; i < 90; i++) {
      const car = visual({ deslotted: true, world: { x: at.x + i * 0.08, z: at.z }, worldAngle: i * 0.3 });
      cam.update(1 / 60, car);
      if (i < 20) continue;
      cam.camera.updateMatrixWorld();
      const p = new THREE.Vector3(car.world.x, 0.5, car.world.z).project(cam.camera);
      expect(Math.abs(p.x)).toBeLessThan(0.6);
      expect(Math.abs(p.y)).toBeLessThan(0.7);
      expect(p.z).toBeLessThan(1);
    }
  });
});

describe('new settings', () => {
  it('default sensibly for settings saved before they existed', () => {
    const s = sanitizeSettings({});
    expect(s).toMatchObject({ vibration: true, screenControls: false, scenery: 'landscape' });
    expect(defaultSettings()).toMatchObject({ vibration: true, screenControls: false, scenery: 'landscape' });
  });

  it('keep a choice and reject nonsense', () => {
    expect(sanitizeSettings({ vibration: false, screenControls: true, scenery: 'room' }))
      .toMatchObject({ vibration: false, screenControls: true, scenery: 'room' });
    expect(sanitizeSettings({ scenery: 'moon' }).scenery).toBe('landscape');
  });
});
