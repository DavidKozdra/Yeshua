/** Playback-speed presets shared by the offline audio engine and settings UI. */
export const TTS_RATE_OPTIONS = [
  { value: 0.85, label: 'Slow' },
  { value: 1, label: 'Normal' },
  { value: 1.15, label: 'Fast' },
  { value: 1.3, label: 'Faster' },
];

export const DEFAULT_TTS_ENGINE = 'browser';
export const TTS_ENGINE_OPTIONS = [
  {
    value: 'browser',
    label: 'Browser voice (recommended)',
  },
  {
    value: 'offline',
    label: 'Offline voice pack (Piper)',
  },
];

const VALID_TTS_ENGINES = new Set(TTS_ENGINE_OPTIONS.map((option) => option.value));

export function normalizeTextToSpeechEngine(value) {
  return VALID_TTS_ENGINES.has(value) ? value : DEFAULT_TTS_ENGINE;
}
