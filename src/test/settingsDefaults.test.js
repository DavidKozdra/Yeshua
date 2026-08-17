import { beforeEach, describe, expect, it } from 'vitest';
import { getSettings, saveSettings } from '../utils/storage';

const SETTINGS_KEY = 'yeshua-settings';

describe('words-of-Christ settings defaults', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('enables red letters and the verse fallback on a fresh install', () => {
    const settings = getSettings();

    expect(settings.showWordsOfChristInRed).toBe(true);
    expect(settings.useVerseRedLetterFallback).toBe(true);
  });

  it('turns both on for installs stored before the defaults changed', () => {
    localStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        showWordsOfChristInRed: false,
        useVerseRedLetterFallback: false,
        fontSize: 20,
      })
    );

    const settings = getSettings();

    expect(settings.showWordsOfChristInRed).toBe(true);
    expect(settings.useVerseRedLetterFallback).toBe(true);
    expect(settings.fontSize).toBe(20);
  });

  it('respects a deliberate opt-out once the migration has run', () => {
    saveSettings({
      ...getSettings(),
      showWordsOfChristInRed: false,
      useVerseRedLetterFallback: false,
    });

    const settings = getSettings();

    expect(settings.showWordsOfChristInRed).toBe(false);
    expect(settings.useVerseRedLetterFallback).toBe(false);
  });

  it('records the settings version so the migration runs only once', () => {
    const migrated = getSettings();
    expect(migrated.settingsVersion).toBe(1);

    saveSettings({ ...migrated, showWordsOfChristInRed: false });

    expect(getSettings().showWordsOfChristInRed).toBe(false);
  });
});
