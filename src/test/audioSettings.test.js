import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TTS_ENGINE,
  normalizeTextToSpeechEngine,
} from '../utils/audioSettings';
import { getSettings, saveSettings } from '../utils/storage';

describe('read-aloud engine settings', () => {
  beforeEach(() => {
    const values = new Map();
    vi.stubGlobal('localStorage', {
      clear: () => values.clear(),
      getItem: (key) => values.get(key) ?? null,
      removeItem: (key) => values.delete(key),
      setItem: (key, value) => values.set(key, String(value)),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('uses browser speech as the default for new and existing settings', () => {
    expect(DEFAULT_TTS_ENGINE).toBe('browser');
    expect(getSettings().textToSpeechEngine).toBe('browser');

    localStorage.setItem('yeshua-settings', JSON.stringify({ fontSize: 18 }));
    expect(getSettings().textToSpeechEngine).toBe('browser');
    expect(normalizeTextToSpeechEngine('unknown')).toBe('browser');
  });

  it('persists an explicit offline Piper selection', () => {
    saveSettings({
      ...getSettings(),
      textToSpeechEngine: 'offline',
    });

    expect(getSettings().textToSpeechEngine).toBe('offline');
  });
});
