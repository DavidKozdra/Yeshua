/**
 * localStorage-backed persistence for app preferences and lightweight state.
 *
 * Owns reading/sanitizing the user settings object (theme, accessibility,
 * translation, holy-day, and text-to-speech preferences), last-read positions,
 * the user profile, and the holy-day reminder log. Emits a 'yeshua-settings-changed'
 * event on save so subscribers stay in sync, and provides import/export/clear
 * helpers for full app data snapshots. All reads defensively normalize stored
 * values so corrupted or outdated data falls back to sane defaults.
 */

import {
  COLOR_VISION_MODES,
  CUSTOM_THEME_DEFAULT,
  DEFAULT_CUSTOM_THEME_NAME,
  createCustomThemeId,
  getCustomThemeById,
  getSystemThemePreference,
  isBuiltInTheme,
  normalizeCustomTheme,
  normalizeCustomThemes,
} from './theme';
import { DEFAULT_TRANSLATION_ID } from './translationConfig';
import { getTranslationById } from './bibleData';
import { HOLY_DAY_OPTIONS } from './holyDays';
import {
  DEFAULT_TTS_ENGINE,
  TTS_RATE_OPTIONS,
  normalizeTextToSpeechEngine,
} from './audioSettings';
import {
  DEFAULT_WORDS_OF_CHRIST_COLOR,
  sanitizeWordsOfChristColor,
} from './wordsOfChrist';
import {
  DEFAULT_PAGE_TURN_ANIMATION,
  normalizePageTurnAnimation,
} from './pageTurnAnimations';

const SETTINGS_KEY = 'yeshua-settings';
const LAST_READ_KEY = 'yeshua-last-read';
const LAST_BOOKS_READ_KEY = 'yeshua-last-books-read';
const LAST_APP_OPENED_AT_KEY = 'yeshua-last-app-opened-at';
const PROFILE_KEY = 'yeshua-profile';
const HOLY_DAY_REMINDER_KEY = 'yeshua-holy-day-reminders';
const SETTINGS_EVENT = 'yeshua-settings-changed';
const VALID_TTS_RATES = new Set(TTS_RATE_OPTIONS.map((option) => option.value));
const DEFAULT_HOLY_DAY_REMINDER_LEAD_DAYS = 2;
const DEFAULT_THEME = getSystemThemePreference();

// Bumped when a default changes in a way that should also reach existing installs.
// Settings stored below this version are run through applySettingsMigrations once,
// after which settingsVersion is persisted so the migration never repeats.
const SETTINGS_VERSION = 1;

const defaults = {
  fontSize: 16,
  lineHeight: 1.6,
  theme: DEFAULT_THEME,
  defaultTranslation: DEFAULT_TRANSLATION_ID,
  enableAnimations: true,
  pageTurnAnimation: DEFAULT_PAGE_TURN_ANIMATION,
  enhancedFocusIndicators: true,
  underlineLinks: false,
  largeTouchTargets: false,
  highContrastText: false,
  increasedLetterSpacing: false,
  increasedWordSpacing: false,
  colorVisionMode: 'default',
  enableBrowserNotifications: false,
  enableWeeklyReadingReminders: false,
  showVerseNumbers: true,
  showWordsOfChristInRed: true,
  useVerseRedLetterFallback: true,
  oneVersePerLine: true,
  showGlobalSearchBar: true,
  enableHolyDayAwareness: true,
  holyDayReminderLeadDays: DEFAULT_HOLY_DAY_REMINDER_LEAD_DAYS,
  holyDayPreferences: Object.fromEntries(
    HOLY_DAY_OPTIONS.map((holiday) => [
      holiday.id,
      {
        enabled: true,
        remindersEnabled: holiday.isHighHolyDay,
      },
    ])
  ),
  showTextToSpeechTool: true,
  textToSpeechEngine: DEFAULT_TTS_ENGINE,
  textToSpeechRate: 1,
  textToSpeechVoice: '',
  announceChapterNumbers: true,
  announceVerseNumbers: true,
  customTheme: CUSTOM_THEME_DEFAULT,
  customThemes: [],
  wordsOfChristColor: DEFAULT_WORDS_OF_CHRIST_COLOR,
  settingsVersion: SETTINGS_VERSION,
};

function normalizeTextToSpeechRate(value) {
  const parsedValue =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseFloat(value)
        : Number.NaN;

  return VALID_TTS_RATES.has(parsedValue) ? parsedValue : defaults.textToSpeechRate;
}

function normalizeHolyDayReminderLeadDays(value) {
  const parsedValue =
    typeof value === 'number'
      ? value
      : typeof value === 'string'
        ? Number.parseInt(value, 10)
        : Number.NaN;

  return Number.isInteger(parsedValue) && parsedValue >= 0 && parsedValue <= 14
    ? parsedValue
    : DEFAULT_HOLY_DAY_REMINDER_LEAD_DAYS;
}

function normalizeHolyDayPreferences(parsedPreferences = {}) {
  return Object.fromEntries(
    HOLY_DAY_OPTIONS.map((holiday) => {
      const holidayPreference = parsedPreferences[holiday.id];

      return [
        holiday.id,
        {
          enabled:
            typeof holidayPreference?.enabled === 'boolean'
              ? holidayPreference.enabled
              : true,
          remindersEnabled:
            typeof holidayPreference?.remindersEnabled === 'boolean'
              ? holidayPreference.remindersEnabled
              : holiday.isHighHolyDay,
        },
      ];
    })
  );
}

function normalizeColorVisionMode(value) {
  return COLOR_VISION_MODES.includes(value) ? value : defaults.colorVisionMode;
}

const BOOLEAN_SETTING_KEYS = [
  'enableAnimations',
  'enhancedFocusIndicators',
  'underlineLinks',
  'largeTouchTargets',
  'highContrastText',
  'increasedLetterSpacing',
  'increasedWordSpacing',
  'enableBrowserNotifications',
  'enableWeeklyReadingReminders',
  'showWordsOfChristInRed',
  'useVerseRedLetterFallback',
  'enableHolyDayAwareness',
  'showTextToSpeechTool',
  'announceChapterNumbers',
  'announceVerseNumbers',
];

function normalizeBooleans(source) {
  const result = {};
  for (const key of BOOLEAN_SETTING_KEYS) {
    result[key] = typeof source[key] === 'boolean' ? source[key] : defaults[key];
  }
  return result;
}

function resolveTheme(parsedSettings, normalizedCustomTheme) {
  let customThemes = normalizeCustomThemes(parsedSettings.customThemes);
  let theme = typeof parsedSettings.theme === 'string' ? parsedSettings.theme : DEFAULT_THEME;

  if (theme === 'custom') {
    const migratedTheme = {
      id: createCustomThemeId(DEFAULT_CUSTOM_THEME_NAME, customThemes),
      name: DEFAULT_CUSTOM_THEME_NAME,
      colors: normalizedCustomTheme,
    };
    customThemes = [migratedTheme, ...customThemes];
    theme = migratedTheme.id;
  }

  if (!isBuiltInTheme(theme) && !getCustomThemeById(customThemes, theme)) {
    theme = DEFAULT_THEME;
  }

  return { theme, customThemes };
}

/**
 * Brings settings stored by an older version up to the current defaults.
 * @param {Object} parsedSettings The raw stored settings.
 * @returns {Object} The settings with any pending migrations applied.
 */
function applySettingsMigrations(parsedSettings) {
  const storedVersion =
    typeof parsedSettings.settingsVersion === 'number' ? parsedSettings.settingsVersion : 0;

  if (storedVersion >= SETTINGS_VERSION) return parsedSettings;

  const migrated = { ...parsedSettings };

  // v1: words of Christ in red, and the verse-level fallback that extends it to
  // translations without word-level data, both became defaults. Enable them for
  // existing installs so red letters show up everywhere, not just KJV/WEB.
  if (storedVersion < 1) {
    migrated.showWordsOfChristInRed = true;
    migrated.useVerseRedLetterFallback = true;
  }

  migrated.settingsVersion = SETTINGS_VERSION;
  return migrated;
}

function normalizeSettings(rawSettings = {}) {
  const parsedSettings = applySettingsMigrations(rawSettings);
  const defaultTranslation = getTranslationById(parsedSettings.defaultTranslation)
    ? parsedSettings.defaultTranslation
    : DEFAULT_TRANSLATION_ID;
  const normalizedCustomTheme = normalizeCustomTheme(parsedSettings.customTheme);
  const { theme, customThemes } = resolveTheme(parsedSettings, normalizedCustomTheme);

  return {
    ...defaults,
    ...parsedSettings,
    ...normalizeBooleans(parsedSettings),
    theme,
    defaultTranslation,
    colorVisionMode: normalizeColorVisionMode(parsedSettings.colorVisionMode),
    pageTurnAnimation: normalizePageTurnAnimation(parsedSettings.pageTurnAnimation),
    holyDayReminderLeadDays: normalizeHolyDayReminderLeadDays(parsedSettings.holyDayReminderLeadDays),
    holyDayPreferences: normalizeHolyDayPreferences(parsedSettings.holyDayPreferences),
    textToSpeechEngine: normalizeTextToSpeechEngine(parsedSettings.textToSpeechEngine),
    textToSpeechRate: normalizeTextToSpeechRate(parsedSettings.textToSpeechRate),
    textToSpeechVoice:
      typeof parsedSettings.textToSpeechVoice === 'string'
        ? parsedSettings.textToSpeechVoice
        : defaults.textToSpeechVoice,
    customTheme: normalizedCustomTheme,
    customThemes,
    wordsOfChristColor: sanitizeWordsOfChristColor(parsedSettings.wordsOfChristColor),
  };
}

/**
 * Reads and normalizes the persisted settings object.
 * @returns {Object} The fully normalized settings, with defaults applied for any
 *   missing, invalid, or absent stored values.
 */
export function getSettings() {
  try {
    const stored = localStorage.getItem(SETTINGS_KEY);
    if (!stored) {
      return normalizeSettings();
    }

    return normalizeSettings(JSON.parse(stored));
  } catch {
    return normalizeSettings();
  }
}

/**
 * Sanitizes and persists settings, then broadcasts a settings-changed event.
 * @param {Object} settings The settings object to store.
 * @returns {void}
 */
export function saveSettings(settings) {
  const customThemes = normalizeCustomThemes(settings.customThemes);
  const activeCustomTheme = getCustomThemeById(customThemes, settings.theme);
  const storedSettings = {
    ...settings,
    ...normalizeBooleans(settings),
    theme:
      typeof settings.theme === 'string' &&
      (isBuiltInTheme(settings.theme) || activeCustomTheme)
        ? settings.theme
        : DEFAULT_THEME,
    colorVisionMode: normalizeColorVisionMode(settings.colorVisionMode),
    pageTurnAnimation: normalizePageTurnAnimation(settings.pageTurnAnimation),
    holyDayReminderLeadDays: normalizeHolyDayReminderLeadDays(settings.holyDayReminderLeadDays),
    holyDayPreferences: normalizeHolyDayPreferences(settings.holyDayPreferences),
    textToSpeechEngine: normalizeTextToSpeechEngine(settings.textToSpeechEngine),
    textToSpeechRate: normalizeTextToSpeechRate(settings.textToSpeechRate),
    textToSpeechVoice:
      typeof settings.textToSpeechVoice === 'string'
        ? settings.textToSpeechVoice
        : defaults.textToSpeechVoice,
    customTheme: activeCustomTheme?.colors || normalizeCustomTheme(settings.customTheme),
    customThemes,
    wordsOfChristColor: sanitizeWordsOfChristColor(settings.wordsOfChristColor),
  };

  localStorage.setItem(SETTINGS_KEY, JSON.stringify(storedSettings));

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent(SETTINGS_EVENT, {
        detail: {
          settings: normalizeSettings(storedSettings),
        },
      })
    );
  }
}

/**
 * Subscribes to settings changes emitted by saveSettings.
 * @param {(settings: Object) => void} listener Called with the latest settings.
 * @returns {() => void} An unsubscribe function (no-op outside the browser).
 */
export function subscribeToSettings(listener) {
  if (typeof window === 'undefined') return () => {};

  function handleSettingsChange(event) {
    listener(event.detail?.settings || getSettings());
  }

  window.addEventListener(SETTINGS_EVENT, handleSettingsChange);
  return () => {
    window.removeEventListener(SETTINGS_EVENT, handleSettingsChange);
  };
}

/**
 * Returns the last Bible reading position, if any.
 * @returns {Object|null} The stored location, or null when unset or unparseable.
 */
export function getLastRead() {
  try {
    const stored = localStorage.getItem(LAST_READ_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

/**
 * Persists the last Bible reading position.
 * @param {Object} location The reading location to store.
 * @returns {void}
 */
export function saveLastRead(location) {
  localStorage.setItem(LAST_READ_KEY, JSON.stringify(location));
}

/**
 * Returns the last library (Books tab) reading position, if any.
 * @returns {Object|null} The stored location, or null when unset or unparseable.
 */
export function getLastBooksRead() {
  try {
    const stored = localStorage.getItem(LAST_BOOKS_READ_KEY);
    return stored ? JSON.parse(stored) : null;
  } catch {
    return null;
  }
}

/**
 * Persists the last library (Books tab) reading position.
 * @param {Object} location The reading location to store.
 * @returns {void}
 */
export function saveLastBooksRead(location) {
  localStorage.setItem(LAST_BOOKS_READ_KEY, JSON.stringify(location));
}

/**
 * Returns the timestamp the app was last opened.
 * @returns {string|null} An ISO timestamp, or null when unset or unreadable.
 */
export function getLastAppOpenedAt() {
  try {
    return localStorage.getItem(LAST_APP_OPENED_AT_KEY) || null;
  } catch {
    return null;
  }
}

/**
 * Persists the app's last-opened timestamp.
 * @param {string} [value] ISO timestamp to store; defaults to the current time.
 * @returns {void}
 */
export function saveLastAppOpenedAt(value = new Date().toISOString()) {
  localStorage.setItem(LAST_APP_OPENED_AT_KEY, value);
}

/**
 * Returns the stored user profile.
 * @returns {{name: string}} The profile, defaulting to { name: '' } when unset
 *   or unparseable.
 */
export function getProfile() {
  try {
    const stored = localStorage.getItem(PROFILE_KEY);
    return stored ? JSON.parse(stored) : { name: '' };
  } catch {
    return { name: '' };
  }
}

/**
 * Persists the user profile.
 * @param {{name: string}} profile The profile to store.
 * @returns {void}
 */
export function saveProfile(profile) {
  localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
}

/**
 * Collects all persisted app data into a single serializable snapshot.
 * @returns {Object} A snapshot containing settings, last-read positions,
 *   last-opened time, profile, and holy-day reminders.
 */
export function exportAppStorageData() {
  return {
    settings: getSettings(),
    lastRead: getLastRead(),
    lastBooksRead: getLastBooksRead(),
    lastAppOpenedAt: getLastAppOpenedAt(),
    profile: getProfile(),
    holyDayReminders: getHolyDayReminderStore(),
  };
}

/**
 * Restores app data from a snapshot produced by exportAppStorageData.
 * @param {Object} [snapshot={}] The snapshot to import.
 * @param {Object} [options={}] Import options.
 * @param {'replace'|'merge'} [options.mode='replace'] In 'replace' mode, absent
 *   snapshot fields clear existing data; in 'merge' mode they are left intact and
 *   object fields are shallow-merged.
 * @returns {void}
 */
export function importAppStorageData(snapshot = {}, options = {}) {
  const { mode = 'replace' } = options;
  const currentSettings = getSettings();
  saveSettings(mode === 'merge' ? { ...currentSettings, ...(snapshot.settings || {}) } : snapshot.settings || currentSettings);

  if (snapshot.lastRead) {
    localStorage.setItem(LAST_READ_KEY, JSON.stringify(snapshot.lastRead));
  } else if (mode !== 'merge') {
    localStorage.removeItem(LAST_READ_KEY);
  }

  if (snapshot.lastBooksRead) {
    localStorage.setItem(LAST_BOOKS_READ_KEY, JSON.stringify(snapshot.lastBooksRead));
  } else if (mode !== 'merge') {
    localStorage.removeItem(LAST_BOOKS_READ_KEY);
  }

  if (snapshot.lastAppOpenedAt) {
    localStorage.setItem(LAST_APP_OPENED_AT_KEY, snapshot.lastAppOpenedAt);
  } else if (mode !== 'merge') {
    localStorage.removeItem(LAST_APP_OPENED_AT_KEY);
  }

  saveProfile(mode === 'merge' ? { ...getProfile(), ...(snapshot.profile || {}) } : snapshot.profile || { name: '' });

  if (snapshot.holyDayReminders && typeof snapshot.holyDayReminders === 'object') {
    const reminders =
      mode === 'merge'
        ? { ...getHolyDayReminderStore(), ...snapshot.holyDayReminders }
        : snapshot.holyDayReminders;
    localStorage.setItem(HOLY_DAY_REMINDER_KEY, JSON.stringify(reminders));
  } else if (mode !== 'merge') {
    localStorage.removeItem(HOLY_DAY_REMINDER_KEY);
  }
}

/**
 * Removes all Yeshua app data from localStorage.
 * @returns {void}
 */
export function clearAppStorageData() {
  localStorage.removeItem(SETTINGS_KEY);
  localStorage.removeItem(LAST_READ_KEY);
  localStorage.removeItem(LAST_BOOKS_READ_KEY);
  localStorage.removeItem(LAST_APP_OPENED_AT_KEY);
  localStorage.removeItem(PROFILE_KEY);
  localStorage.removeItem(HOLY_DAY_REMINDER_KEY);
}

function getHolyDayReminderStore() {
  try {
    const stored = localStorage.getItem(HOLY_DAY_REMINDER_KEY);
    return stored ? JSON.parse(stored) : {};
  } catch {
    return {};
  }
}

/**
 * Reports whether a holy-day reminder has already been shown.
 * @param {string} reminderKey The unique key identifying the reminder.
 * @returns {boolean} True if the reminder has been recorded as seen.
 */
export function hasSeenHolyDayReminder(reminderKey) {
  return Boolean(getHolyDayReminderStore()[reminderKey]);
}

/**
 * Records a holy-day reminder as seen, pruning the log to the 60 most recent
 * entries and discarding any with unparseable timestamps.
 * @param {string} reminderKey The unique key identifying the reminder.
 * @returns {void}
 */
export function markHolyDayReminderSeen(reminderKey) {
  const reminders = getHolyDayReminderStore();
  reminders[reminderKey] = new Date().toISOString();

  // Pre-compute timestamps and drop entries with unparseable dates so a single
  // corrupted value can't scramble the sort and evict valid recent reminders.
  const trimmedEntries = Object.entries(reminders)
    .map(([key, value]) => [key, value, new Date(value).getTime()])
    .filter(([, , time]) => Number.isFinite(time))
    .sort((left, right) => right[2] - left[2])
    .slice(0, 60)
    .map(([key, value]) => [key, value]);

  localStorage.setItem(HOLY_DAY_REMINDER_KEY, JSON.stringify(Object.fromEntries(trimmedEntries)));
}
