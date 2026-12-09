import { describe, expect, it } from 'vitest';
import { defaultSettings, sanitizeSettings } from '../src/core/Settings';

describe('settings', () => {
  it('defaults the accessibility options to the system and the design', () => {
    const s = defaultSettings();
    expect(s.reduceMotion).toBe('auto');
    expect(s.uiScale).toBe(1);
    expect(s.contrastMarkers).toBe(false);
  });

  it('keeps valid accessibility options and drops junk', () => {
    const ok = sanitizeSettings({ reduceMotion: 'on', uiScale: 1.3, contrastMarkers: true });
    expect(ok.reduceMotion).toBe('on');
    expect(ok.uiScale).toBe(1.3);
    expect(ok.contrastMarkers).toBe(true);
    const bad = sanitizeSettings({ reduceMotion: 'loud', uiScale: 7, contrastMarkers: 'yes' });
    expect(bad.reduceMotion).toBe('auto');
    expect(bad.uiScale).toBe(1);
    expect(bad.contrastMarkers).toBe(false);
  });

  it('keeps knock-offs from behind off and the deslot penalty at 2 s by default', () => {
    const s = defaultSettings();
    expect(s.rearKnockOff).toBe(false);
    expect(s.deslotPenalty).toBe(2);
    expect(sanitizeSettings({}).rearKnockOff).toBe(false);
    expect(sanitizeSettings({ rearKnockOff: true }).rearKnockOff).toBe(true);
    expect(sanitizeSettings({ rearKnockOff: 'yes' }).rearKnockOff).toBe(false);
  });

  it('holds the deslot penalty to whole seconds from 1 to 10', () => {
    expect(sanitizeSettings({ deslotPenalty: 5 }).deslotPenalty).toBe(5);
    expect(sanitizeSettings({ deslotPenalty: 0 }).deslotPenalty).toBe(1);
    expect(sanitizeSettings({ deslotPenalty: 42 }).deslotPenalty).toBe(10);
    expect(sanitizeSettings({ deslotPenalty: 3.6 }).deslotPenalty).toBe(4);
    expect(sanitizeSettings({ deslotPenalty: 'lots' }).deslotPenalty).toBe(2);
    expect(sanitizeSettings({}).deslotPenalty).toBe(2);
  });

  it('shows reactions unless they were hidden on purpose', () => {
    expect(defaultSettings().hideReactions).toBe(false);
    expect(sanitizeSettings({ hideReactions: true }).hideReactions).toBe(true);
    expect(sanitizeSettings({ hideReactions: 'yes' }).hideReactions).toBe(false);
  });
});
