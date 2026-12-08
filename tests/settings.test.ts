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

  it('shows reactions unless they were hidden on purpose', () => {
    expect(defaultSettings().hideReactions).toBe(false);
    expect(sanitizeSettings({ hideReactions: true }).hideReactions).toBe(true);
    expect(sanitizeSettings({ hideReactions: 'yes' }).hideReactions).toBe(false);
  });
});
