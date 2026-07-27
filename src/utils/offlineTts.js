/**
 * Offline neural read-aloud engine.
 *
 * Piper turns each bundled verse into a WAV Blob on the device. Playback uses
 * a normal HTMLAudioElement; this module never calls the Web Speech API.
 * The voice model is stored in OPFS after its first download and the PWA
 * service worker caches Piper/ONNX runtime files for later offline sessions.
 */

export const OFFLINE_TTS_VOICE_ID = 'en_US-lessac-low';
export const OFFLINE_TTS_CACHE_NAME = 'offline-tts-runtime-v1';

const OFFLINE_TTS_RUNTIME_URLS = [
  'https://cdnjs.cloudflare.com/ajax/libs/onnxruntime-web/1.18.0/ort-wasm-simd.wasm',
  'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.wasm',
  'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/piper_phonemize.data',
];

let sessionPromise = null;

export function isOfflineTextToSpeechSupported() {
  return Boolean(
    typeof window !== 'undefined' &&
    typeof window.Audio !== 'undefined' &&
    typeof window.WebAssembly !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    navigator.storage?.getDirectory &&
    typeof caches !== 'undefined'
  );
}

/**
 * Whether the browser can provide a non-local read-aloud fallback.
 *
 * Browser voices may be provided by the operating system or by a browser
 * service, so this path is not guaranteed to work without connectivity.
 */
export function isOnlineTextToSpeechSupported() {
  return Boolean(
    typeof window !== 'undefined' &&
    typeof window.SpeechSynthesisUtterance !== 'undefined' &&
    window.speechSynthesis
  );
}

export function isTextToSpeechSupported() {
  return isOfflineTextToSpeechSupported() || isOnlineTextToSpeechSupported();
}

async function getPiperSession(onProgress) {
  if (!sessionPromise) {
    sessionPromise = import('@mintplex-labs/piper-tts-web')
      .then(({ TtsSession }) => TtsSession.create({
        voiceId: OFFLINE_TTS_VOICE_ID,
        progress: onProgress,
      }))
      .catch((error) => {
        sessionPromise = null;
        throw error;
      });
  }
  return sessionPromise;
}

export async function isOfflineVoiceInstalled() {
  if (!isOfflineTextToSpeechSupported()) return false;
  try {
    const { stored } = await import('@mintplex-labs/piper-tts-web');
    const modelInstalled = (await stored()).includes(OFFLINE_TTS_VOICE_ID);
    if (!modelInstalled || typeof caches === 'undefined') return false;

    const runtimeCache = await caches.open(OFFLINE_TTS_CACHE_NAME);
    const runtimeInstalled = await Promise.all(
      OFFLINE_TTS_RUNTIME_URLS.map((url) => runtimeCache.match(url))
    );
    return runtimeInstalled.every(Boolean);
  } catch {
    return false;
  }
}

async function cacheOfflineRuntime(onPhase) {
  const runtimeCache = await caches.open(OFFLINE_TTS_CACHE_NAME);
  let completed = 0;

  for (const url of OFFLINE_TTS_RUNTIME_URLS) {
    if (!(await runtimeCache.match(url))) {
      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Could not download an offline audio runtime file (${response.status}).`);
      }
      await runtimeCache.put(url, response.clone());
    }
    completed += 1;
    onPhase?.({ phase: 'runtime', completed, total: OFFLINE_TTS_RUNTIME_URLS.length });
  }
}

export async function installOfflineVoice(onProgress, onPhase) {
  if (!isOfflineTextToSpeechSupported()) {
    throw new Error('Offline audio is not supported by this browser.');
  }

  // Ask the browser not to evict the installed model/cache under storage
  // pressure. Rejection is non-fatal; browsers may grant persistence based on
  // engagement instead of prompting.
  try {
    await navigator.storage.persist?.();
  } catch {
    // The pack can still be installed in best-effort storage.
  }

  onPhase?.({ phase: 'runtime', completed: 0, total: OFFLINE_TTS_RUNTIME_URLS.length });
  await cacheOfflineRuntime(onPhase);

  // Creating the session downloads the model into OPFS and initializes ONNX.
  // A real prediction also loads the phonemizer and proves every component can
  // run locally before Settings reports the pack as ready.
  onPhase?.({ phase: 'model' });
  const session = await getPiperSession(onProgress);
  onPhase?.({ phase: 'verify' });
  await session.predict('Offline audio is ready.');
  onPhase?.({ phase: 'complete' });
}

export async function removeOfflineVoice() {
  const { remove } = await import('@mintplex-labs/piper-tts-web');
  sessionPromise = null;
  await remove(OFFLINE_TTS_VOICE_ID);
  if (typeof caches !== 'undefined') {
    await caches.delete(OFFLINE_TTS_CACHE_NAME);
  }
}

function buildVerseText({ verse, index, bookName, chapter, announceChapterNumbers, announceVerseNumbers }) {
  const prefix = [];
  if (index === 0 && announceChapterNumbers && bookName) prefix.push(`${bookName} ${chapter}`);
  if (announceVerseNumbers) prefix.push(`verse ${verse.verse}`);
  return prefix.length ? `${prefix.join(', ')}. ${verse.text}` : verse.text;
}

/**
 * Generate and play a chapter one verse at a time with exact verse tracking.
 * Returns the same controller shape as the former browser-synthesis engine.
 */
export function speakChapterOffline({
  bookName,
  chapter,
  verses,
  rate = 1,
  announceChapterNumbers = true,
  announceVerseNumbers = true,
  volume = 1,
  onVerseStart,
  onPlaybackStateChange,
  onComplete,
  onError,
  onProgress,
}) {
  if (!isOfflineTextToSpeechSupported()) {
    throw new Error('Offline audio is not supported by this browser.');
  }

  const queue = Array.isArray(verses)
    ? verses.filter((verse) => typeof verse?.text === 'string' && verse.text.trim())
    : [];
  if (!queue.length) {
    onComplete?.();
    return () => {};
  }

  const audio = new window.Audio();
  audio.preload = 'auto';
  audio.preservesPitch = true;
  audio.volume = Math.max(0, Math.min(Number(volume), 1));
  audio.playbackRate = rate;

  let cancelled = false;
  let paused = false;
  let currentUrl = '';
  let generation = 0;

  function releaseUrl() {
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = '';
  }

  function fail(error) {
    if (cancelled) return;
    cancelled = true;
    audio.pause();
    releaseUrl();
    onError?.(error?.message || error || 'Offline audio playback failed.');
  }

  async function generateAt(index) {
    const session = await getPiperSession(onProgress);
    return session.predict(buildVerseText({
      verse: queue[index],
      index,
      bookName,
      chapter,
      announceChapterNumbers,
      announceVerseNumbers,
    }));
  }

  async function playAt(index, pendingWav = null) {
    if (cancelled) return;
    const verse = queue[index];
    if (!verse) {
      cancelled = true;
      releaseUrl();
      onComplete?.();
      return;
    }

    const activeGeneration = ++generation;
    try {
      const wav = await (pendingWav || generateAt(index));
      if (cancelled || activeGeneration !== generation) return;

      releaseUrl();
      currentUrl = URL.createObjectURL(wav);
      audio.src = currentUrl;
      audio.playbackRate = rate;
      onVerseStart?.(verse.verse);

      // Generate the next verse while this one is playing. ONNX inference is
      // finished before the same session is reused, and normal verse playback
      // gives the next WAV enough time to become gapless on typical devices.
      const nextWav = queue[index + 1] ? generateAt(index + 1) : null;
      nextWav?.catch(() => {});
      audio.onended = () => playAt(index + 1, nextWav);
      audio.onerror = () => fail(new Error('The generated verse audio could not be played.'));
      if (!paused) await audio.play();
    } catch (error) {
      fail(error);
    }
  }

  playAt(0);

  const cleanup = () => {
    if (cancelled) return;
    cancelled = true;
    generation += 1;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    releaseUrl();
  };

  cleanup.setVolume = (nextVolume) => {
    audio.volume = Math.max(0, Math.min(Number(nextVolume), 1));
  };
  cleanup.pause = () => {
    if (cancelled || paused) return false;
    paused = true;
    audio.pause();
    onPlaybackStateChange?.('paused');
    return true;
  };
  cleanup.resume = () => {
    if (cancelled || !paused) return false;
    paused = false;
    if (audio.src) audio.play().catch(fail);
    onPlaybackStateChange?.('playing');
    return true;
  };
  cleanup.isPaused = () => paused;

  return cleanup;
}

/**
 * Read a chapter with the browser voice service when the offline pack is not
 * available. The controller mirrors speakChapterOffline so the player keeps
 * the same verse tracking and pause/resume controls.
 */
export function speakChapterOnline({
  bookName,
  chapter,
  verses,
  rate = 1,
  announceChapterNumbers = true,
  announceVerseNumbers = true,
  volume = 1,
  onVerseStart,
  onPlaybackStateChange,
  onComplete,
  onError,
}) {
  if (!isOnlineTextToSpeechSupported()) {
    throw new Error('Online audio is not available in this browser.');
  }

  const queue = Array.isArray(verses)
    ? verses.filter((verse) => typeof verse?.text === 'string' && verse.text.trim())
    : [];
  const synthesis = window.speechSynthesis;
  let cancelled = false;
  let paused = false;
  let currentUtterance = null;

  function fail(error) {
    if (cancelled) return;
    cancelled = true;
    synthesis.cancel();
    onError?.(error?.message || error || 'Online audio playback failed.');
  }

  function playAt(index) {
    if (cancelled) return;
    const verse = queue[index];
    if (!verse) {
      cancelled = true;
      onComplete?.();
      return;
    }

    const utterance = new window.SpeechSynthesisUtterance(
      buildVerseText({
        verse,
        index,
        bookName,
        chapter,
        announceChapterNumbers,
        announceVerseNumbers,
      })
    );
    utterance.rate = rate;
    utterance.volume = Math.max(0, Math.min(Number(volume), 1));
    utterance.onstart = () => {
      if (cancelled) return;
      onVerseStart?.(verse.verse);
      onPlaybackStateChange?.('playing');
    };
    utterance.onend = () => {
      if (cancelled) return;
      playAt(index + 1);
    };
    utterance.onerror = (event) => {
      if (cancelled || event?.error === 'canceled' || event?.error === 'interrupted') return;
      fail(new Error('Online audio playback failed.'));
    };

    currentUtterance = utterance;
    try {
      synthesis.speak(utterance);
    } catch (error) {
      fail(error);
    }
  }

  if (!queue.length) {
    onComplete?.();
    return () => {};
  }

  playAt(0);

  const cleanup = () => {
    if (cancelled) return;
    cancelled = true;
    synthesis.cancel();
    currentUtterance = null;
  };

  cleanup.setVolume = (nextVolume) => {
    if (currentUtterance) {
      currentUtterance.volume = Math.max(0, Math.min(Number(nextVolume), 1));
    }
  };
  cleanup.pause = () => {
    if (cancelled || paused) return false;
    paused = true;
    synthesis.pause();
    onPlaybackStateChange?.('paused');
    return true;
  };
  cleanup.resume = () => {
    if (cancelled || !paused) return false;
    paused = false;
    synthesis.resume();
    onPlaybackStateChange?.('playing');
    return true;
  };
  cleanup.isPaused = () => paused;

  return cleanup;
}
