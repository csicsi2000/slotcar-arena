import { describe, expect, it } from 'vitest';
import { CameraController } from '../src/render/CameraController';

describe('CameraController', () => {
  it('starts in follow mode', () => {
    expect(new CameraController(1.6).mode).toBe('follow');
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
});
