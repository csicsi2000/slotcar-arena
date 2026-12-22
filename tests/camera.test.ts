import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { CarVisual } from '../src/core/types';
import { CAR_DESIGNS, driftAngle } from '../src/core/types';
import { CameraController } from '../src/render/CameraController';
import { cockpitEye, styleOf } from '../src/render/CarRenderer';
import { PHYSICS } from '../src/physics/CarPhysics';
import { makeTrack, testMap } from './helpers';

function car(s: number, speed: number, slide = 0, gripLoad = 0, track = makeTrack()): CarVisual {
  return {
    id: 0, name: 'P1', colorIndex: 0, s, lateral: 0, speed, inPit: false, deslotted: false,
    world: track.pointAt(s, 0), worldY: 0, falling: false, worldAngle: 0,
    gripLoad, lane: 0, lap: 0, position: 1, bestLap: 0, lastLap: 0, laps: [],
    penalties: 0, wear: 0, slide, finished: false, fuel: 1, pitRequest: false,
    pitTimer: 0, yawOffset: 0, jumpStart: false,
  };
}

describe('CameraController', () => {
  it('starts in follow mode', () => {
    expect(new CameraController(1.6).mode).toBe('follow');
  });

  it('cycles follow → driver → overview → follow', () => {
    const cam = new CameraController(1.6);
    expect(cam.toggle()).toBe('driver');
    expect(cam.toggle()).toBe('overview');
    expect(cam.toggle()).toBe('follow');
  });

  it('frames the car higher on a phone, clear of the lap panel', () => {
    const track = makeTrack();
    const screenY = (raised: boolean) => {
      const cam = new CameraController(2.1);
      cam.setTrack(track);
      cam.raised = raised;
      for (let i = 0; i < 240; i++) cam.update(1 / 60, car(5, 0, 0, 0, track));
      cam.camera.updateMatrixWorld();
      const at = track.pointAt(5, 0);
      return new THREE.Vector3(at.x, track.surfaceY(5, 0), at.z).project(cam.camera).y;
    };
    expect(screenY(true)).toBeGreaterThan(screenY(false) + 0.2);
  });

  it('zooms the overview and the follow camera independently', () => {
    const cam = new CameraController(1.6);
    cam.setMode('overview');
    const initial = cam.zoomLevel;
    cam.zoomByScale(1.25); // spread fingers / "+"
    expect(cam.zoomLevel).toBeLessThan(initial);

    cam.setMode('follow');
    // Entering follow starts from the default zoom.
    expect(cam.zoomLevel).toBeCloseTo(1, 6);
    cam.zoomByScale(1.25);
    expect(cam.zoomLevel).toBeLessThan(1);

    cam.setMode('overview');
    // The overview keeps the zoom it had before follow mode.
    expect(cam.zoomLevel).toBeCloseTo(initial / 1.25, 6);
  });

  it('clamps zoom and ignores invalid pinch ratios', () => {
    const cam = new CameraController(1.6);
    cam.setMode('follow');
    for (let i = 0; i < 50; i++) cam.zoomByScale(2);
    expect(cam.zoomLevel).toBeGreaterThanOrEqual(0.42);
    for (let i = 0; i < 50; i++) cam.zoomByScale(0.5);
    expect(cam.zoomLevel).toBeLessThanOrEqual(2.2);

    const before = cam.zoomLevel;
    cam.zoomByScale(0);
    cam.zoomByScale(Number.NaN);
    expect(cam.zoomLevel).toBe(before);
  });

  it('treats a positive wheel delta as zoom out', () => {
    const cam = new CameraController(1.6);
    cam.setMode('follow');
    cam.zoomBy(300);
    expect(cam.zoomLevel).toBeGreaterThan(1);
  });

  it('keeps the cockpit view at fixed zoom — it is the driver\'s own eyes', () => {
    const cam = new CameraController(1.6);
    const track = makeTrack();
    cam.setTrack(track);
    cam.setMode('driver');
    cam.zoomByScale(1.25);
    cam.zoomBy(300);
    expect(cam.zoomLevel).toBe(1);
    // The stored follow zoom is untouched, so leaving the cockpit restores it.
    cam.setMode('follow');
    expect(cam.zoomLevel).toBeCloseTo(1, 6);
  });

  it('puts the cockpit camera at the driver\'s helmet, looking down the road', () => {
    const cam = new CameraController(1.6);
    const track = makeTrack();
    cam.setTrack(track);
    const s = track.length * 0.3;
    cam.setMode('driver');
    cam.update(1.2, car(s, 30));
    cam.update(0.016, car(s, 30));

    // Head height above the lane, a little ahead of the helmet position.
    const p = track.pointAt(s, 0);
    const heading = track.headingAt(s);
    const expected = {
      x: p.x + Math.cos(heading) * 0.55,
      y: track.sampleAt(s).y + 1.38,
      z: p.z + Math.sin(heading) * 0.55,
    };
    const got = cam.camera.position;
    for (const key of ['x', 'y', 'z'] as const) {
      expect(Math.abs(got[key] - expected[key])).toBeLessThan(0.6);
    }
    // And it looks ahead, not down at the car.
    expect(cam.camera.fov).toBeGreaterThan(50);
  });

  it('swings the cockpit view with the drift like the car body', () => {
    const cam = new CameraController(1.6);
    const track = makeTrack();
    cam.setTrack(track);
    // Find a genuinely curved stretch of the oval (the long sides).
    let s = 0;
    for (let d = 0; d < track.length; d += 1) {
      if (Math.abs(track.curvatureAt(d)) > 0.02) { s = d; break; }
    }
    cam.setMode('driver');
    cam.update(1.2, car(s, 40));
    const calm = cam.camera.position.clone();

    // Same spot, sliding hard: the view must have rotated with the tail.
    cam.update(1.2, car(s, 40, 0.9, 0.9));
    cam.update(0.016, car(s, 40, 0.9, 0.9));
    const drift = cam.camera.position;
    expect(Math.hypot(drift.x - calm.x, drift.z - calm.z)).toBeGreaterThan(0.02);
  });

  it('stays welded to the helmet instead of lagging behind at speed', () => {
    const cam = new CameraController(1.6);
    const track = makeTrack();
    cam.setTrack(track);
    cam.setMode('driver');
    const a = track.length * 0.3;
    const b = track.length * 0.45;
    cam.update(0.016, car(a, 60, 0, 0, track));
    // One frame later the car has jumped forward; the eye must jump with it,
    // not ease in behind the helmet.
    cam.update(0.016, car(b, 60, 0, 0, track));
    const p = track.pointAt(b, 0);
    const heading = track.headingAt(b);
    const eye = cockpitEye(styleOf({ colorIndex: 0 }));
    expect(cam.camera.position.x).toBeCloseTo(p.x + Math.cos(heading) * eye.x, 5);
    expect(cam.camera.position.y).toBeCloseTo(track.sampleAt(b).y + eye.y, 5);
    expect(cam.camera.position.z).toBeCloseTo(p.z + Math.sin(heading) * eye.x, 5);
  });

  it('keeps the view locked to the car body — no lag, no swing of its own', () => {
    const cam = new CameraController(1.6);
    const track = makeTrack();
    cam.setTrack(track);
    cam.setMode('driver');
    let s = 0;
    for (let d = 0; d < track.length; d += 1) {
      if (Math.abs(track.curvatureAt(d)) > 0.02) { s = d; break; }
    }
    // Two very different poses one short frame apart: the camera must
    // already face exactly where the car body faces, not ease toward it.
    cam.update(0.016, car(s, 10, 0, 0, track));
    const visual = car(track.wrapS(s + 30), 60, 0.9, 0.95, track);
    cam.update(0.016, visual);
    const k = track.sampleAt(visual.s).curvature;
    const slip = driftAngle(k, visual.slide, visual.gripLoad, visual.speed, PHYSICS.maxSpeed);
    const body = new THREE.Quaternion().setFromEuler(new THREE.Euler(
      slip * 0.22, -track.headingAt(visual.s) - slip, track.slopeAt(visual.s), 'YZX',
    ));
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.camera.quaternion);
    const nose = new THREE.Vector3(1, 0, 0).applyQuaternion(body);
    expect(forward.angleTo(nose)).toBeLessThan(1e-6);
  });

  it('puts the eye inside every body style helmet', () => {
    for (let style = 0; style < CAR_DESIGNS.length; style++) {
      const eye = cockpitEye(style);
      expect(eye.y).toBeGreaterThan(1);
      expect(eye.y).toBeLessThan(1.5);
      expect(Math.abs(eye.x)).toBeLessThan(0.2);
    }
  });

  it('banks with the car and pitches with the track gradient', () => {
    const cam = new CameraController(1.6);
    const track = makeTrack();
    cam.setTrack(track);

    // Roll: a sliding corner tips the camera's up axis away from world up,
    // exactly like the car body banks toward the outside.
    let s = 0;
    for (let d = 0; d < track.length; d += 1) {
      if (Math.abs(track.curvatureAt(d)) > 0.02) { s = d; break; }
    }
    cam.setMode('driver');
    cam.update(1.2, car(s, 40, 0.9, 0.9, track));
    cam.update(0.016, car(s, 40, 0.9, 0.9, track));
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.camera.quaternion);
    expect(Math.abs(up.x) + Math.abs(up.z)).toBeGreaterThan(0.005);

    // Pitch: on a climb the view tips upward with the car's nose.
    const hilly = testMap();
    hilly.elevations = [
      { at: 0, height: 0 }, { at: 0.30, height: 0 }, { at: 0.40, height: 5.2 },
      { at: 0.60, height: 5.2 }, { at: 0.70, height: 0 },
    ];
    const hillTrack = makeTrack(hilly);
    const hillCam = new CameraController(1.6);
    hillCam.setTrack(hillTrack);
    hillCam.setMode('driver');
    const climb = hillTrack.length * 0.35;
    hillCam.update(1.2, car(climb, 30, 0, 0, hillTrack));
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(hillCam.camera.quaternion);
    expect(forward.y).toBeGreaterThan(0.005);
  });
});

