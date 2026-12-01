import { describe, expect, it } from 'vitest';
import type { CarVisual } from '../src/core/types';
import { CameraController } from '../src/render/CameraController';
import { makeTrack } from './helpers';

function car(s: number, speed: number, slide = 0, gripLoad = 0): CarVisual {
  const track = makeTrack();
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
});

