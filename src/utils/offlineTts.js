/**
 * Offline neural read-aloud engine.
 *
 * Piper turns each bundled verse into a WAV Blob on the device. Playback uses
 * a normal HTMLAudioElement; this module never calls the Web Speech API.
 * The voice model is stored in OPFS after its first download and the PWA
 * service worker caches Piper/ONNX runtime files for later offline sessions.
 */

export const OFFLINE_TTS_VOICE_ID = 'en_US-lessac-low';

let sessionPromise = null;

export function isOfflineTextToSpeechSupported() {
  return Boolean(
    typeof window !== 'undefined' &&
    typeof window.Audio !== 'undefined' &&
    typeof window.WebAssembly !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    navigator.storage?.getDirectory
  );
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
  const { stored } = await import('@mintplex-labs/piper-tts-web');
  return (await stored()).includes(OFFLINE_TTS_VOICE_ID);
}

export async function installOfflineVoice(onProgress) {
  if (!isOfflineTextToSpeechSupported()) {
    throw new Error('Offline audio is not supported by this browser.');
  }
  const { download } = await import('@mintplex-labs/piper-tts-web');
  await download(OFFLINE_TTS_VOICE_ID, onProgress);
}

export async function removeOfflineVoice() {
  const { remove } = await import('@mintplex-labs/piper-tts-web');
  sessionPromise = null;
  await remove(OFFLINE_TTS_VOICE_ID);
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
