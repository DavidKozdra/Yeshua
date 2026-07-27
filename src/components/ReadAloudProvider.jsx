import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { fetchChapter } from '../utils/api';
import { getBookById, getTranslationById } from '../utils/bibleData';
import {
  getNextBibleChapter,
  getPreviousBibleChapter,
} from '../utils/bibleNavigation';
import {
  isOnlineTextToSpeechSupported,
  isOfflineTextToSpeechSupported,
  isTextToSpeechSupported,
  isOfflineVoiceInstalled,
  prepareOfflineAudioPlayback,
  prepareOnlineSpeechPlayback,
  speakChapterOnline,
  speakChapterOffline,
} from '../utils/offlineTts';
import { useAppSettings } from '../hooks/useAppSettings';

const ReadAloudContext = createContext(null);
const SESSION_STORAGE_KEY = 'yeshua-read-aloud-session';
const SESSION_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const IDLE_STATE = {
  status: 'idle',
  translationId: null,
  bookId: null,
  chapter: null,
  verse: null,
  continuous: true,
  offlineProgress: null,
  audioMode: null,
  error: '',
};

function readStoredSession() {
  if (typeof window === 'undefined' || !window.sessionStorage) return null;

  try {
    const stored = JSON.parse(window.sessionStorage.getItem(SESSION_STORAGE_KEY));
    if (
      !stored ||
      typeof stored.translationId !== 'string' ||
      typeof stored.bookId !== 'string' ||
      !Number.isInteger(stored.chapter) ||
      Date.now() - stored.updatedAt > SESSION_MAX_AGE_MS
    ) {
      return null;
    }

    return {
      ...IDLE_STATE,
      status: 'paused',
      translationId: stored.translationId,
      bookId: stored.bookId,
      chapter: stored.chapter,
      verse: Number.isInteger(stored.verse) ? stored.verse : 1,
      continuous: stored.continuous !== false,
    };
  } catch {
    return null;
  }
}

function persistSession(state) {
  if (typeof window === 'undefined' || !window.sessionStorage) return;

  if (!['loading', 'playing', 'paused'].includes(state.status)) {
    window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
    return;
  }

  window.sessionStorage.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({
      translationId: state.translationId,
      bookId: state.bookId,
      chapter: state.chapter,
      verse: state.verse,
      continuous: state.continuous,
      updatedAt: Date.now(),
    })
  );
}

function targetKey(target) {
  return target ? `${target.translationId}:${target.bookId}:${target.chapter}` : '';
}

export function ReadAloudProvider({ children }) {
  const settings = useAppSettings();
  const [state, setState] = useState(() => readStoredSession() || IDLE_STATE);
  const [volume, setVolumeState] = useState(1);
  const controllerRef = useRef(null);
  const stateRef = useRef(state);
  const settingsRef = useRef(settings);
  const requestIdRef = useRef(0);
  const playTargetRef = useRef(null);
  const prefetchedChapterRef = useRef(null);
  const offlineFailureRef = useRef(false);

  useEffect(() => {
    stateRef.current = state;
    persistSession(state);
  }, [state]);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const stop = useCallback(() => {
    requestIdRef.current += 1;
    const controller = controllerRef.current;
    controllerRef.current = null;
    controller?.();
    prefetchedChapterRef.current = null;
    setState(IDLE_STATE);
  }, []);

  const playTarget = useCallback(async function playTarget(target, options = {}) {
    if (!isTextToSpeechSupported()) {
      setState({
        ...IDLE_STATE,
        status: 'error',
        error: 'Audio playback is not available in this browser.',
      });
      return false;
    }

    const book = getBookById(target.bookId);
    const translation = getTranslationById(target.translationId);
    if (!book || !translation) {
      setState({
        ...IDLE_STATE,
        status: 'error',
        error: 'The requested Bible chapter is not available.',
      });
      return false;
    }

    requestIdRef.current += 1;
    const requestId = requestIdRef.current;
    const previousController = controllerRef.current;
    controllerRef.current = null;
    previousController?.();

    // This must happen synchronously inside the original tap. Mobile Safari
    // may otherwise reject audio.play() after chapter lookup and local neural
    // synthesis have crossed asynchronous boundaries.
    const preparedPlayback = isOfflineTextToSpeechSupported()
      ? prepareOfflineAudioPlayback()
      : null;
    prepareOnlineSpeechPlayback();
    let preparedPlaybackClaimed = false;

    const continuous = options.continuous !== false;
    const startVerse = Number.isInteger(options.startVerse) ? options.startVerse : 1;
    const nextState = {
      status: 'loading',
      translationId: target.translationId,
      bookId: target.bookId,
      chapter: target.chapter,
      verse: startVerse,
      continuous,
      offlineProgress: null,
      audioMode: null,
      error: '',
    };
    setState(nextState);

    try {
      const key = targetKey(target);
      const prefetched = prefetchedChapterRef.current;
      const verses =
        options.verses ||
        (prefetched?.key === key
          ? await prefetched.promise
          : await fetchChapter(target.translationId, target.bookId, target.chapter, {
              offlineOnly: true,
            }));

      if (requestId !== requestIdRef.current) return false;

      const remainingVerses = verses.filter((verse) => verse.verse >= startVerse);
      if (!remainingVerses.length) {
        throw new Error('This chapter does not contain readable verses.');
      }

      const nextTarget = getNextBibleChapter(target.bookId, target.chapter);
      if (continuous && nextTarget) {
        const prefetchedTarget = {
          translationId: target.translationId,
          ...nextTarget,
        };
        prefetchedChapterRef.current = {
          key: targetKey(prefetchedTarget),
          promise: fetchChapter(
            prefetchedTarget.translationId,
            prefetchedTarget.bookId,
            prefetchedTarget.chapter,
            { offlineOnly: true }
          ),
        };
        prefetchedChapterRef.current.promise.catch(() => {});
      } else {
        prefetchedChapterRef.current = null;
      }

      const activeSettings = settingsRef.current;
      // Prefer the installed local pack. Until the startup pack finishes (or
      // if this browser cannot run it), keep read-aloud available through the
      // browser voice service instead.
      const offlineReady =
        !offlineFailureRef.current &&
        isOfflineTextToSpeechSupported() &&
        await isOfflineVoiceInstalled();
      if (requestId !== requestIdRef.current) {
        preparedPlayback?.release();
        return false;
      }
      const speakChapter = offlineReady || !isOnlineTextToSpeechSupported()
        ? speakChapterOffline
        : speakChapterOnline;
      const usesOfflinePack = speakChapter === speakChapterOffline;
      if (!usesOfflinePack) {
        preparedPlayback?.release();
      }
      let activeVerse = startVerse;
      const handleVerseStart = (verse) => {
        activeVerse = verse;
        setState((current) => (
          requestId === requestIdRef.current
            ? { ...current, status: 'playing', verse, offlineProgress: null, error: '' }
            : current
        ));
      };
      const handlePlaybackStateChange = (playbackState) => {
        setState((current) => (
          requestId === requestIdRef.current
            ? {
                ...current,
                status: playbackState === 'paused' ? 'paused' : 'playing',
              }
            : current
        ));
      };
      const handleComplete = () => {
        if (requestId !== requestIdRef.current) return;
        controllerRef.current = null;

        if (continuous && nextTarget) {
          playTargetRef.current?.({
            translationId: target.translationId,
            ...nextTarget,
          }, { continuous: true });
          return;
        }

        prefetchedChapterRef.current = null;
        setState(IDLE_STATE);
      };
      const handleTerminalError = (message) => {
        if (requestId !== requestIdRef.current) return;
        controllerRef.current = null;
        setState((current) => ({
          ...current,
          status: 'error',
          error:
            typeof message === 'string' && message.trim()
              ? message
              : 'Speech playback failed.',
        }));
      };
      const sharedSpeakerOptions = {
        bookName: book.name,
        chapter: target.chapter,
        rate: activeSettings.textToSpeechRate,
        announceChapterNumbers: activeSettings.announceChapterNumbers,
        announceVerseNumbers: activeSettings.announceVerseNumbers,
        volume,
        onVerseStart: handleVerseStart,
        onPlaybackStateChange: handlePlaybackStateChange,
        onComplete: handleComplete,
      };
      let usedOnlineFallback = !usesOfflinePack;

      const startOnlineFallback = (message) => {
        if (
          requestId !== requestIdRef.current ||
          usedOnlineFallback ||
          !isOnlineTextToSpeechSupported()
        ) {
          handleTerminalError(message);
          return null;
        }

        usedOnlineFallback = true;
        offlineFailureRef.current = true;
        preparedPlayback?.release();
        const fallbackVerses = remainingVerses.filter((verse) => verse.verse >= activeVerse);

        setState((current) => ({
          ...current,
          status: 'loading',
          audioMode: 'online',
          offlineProgress: null,
          error: '',
        }));

        try {
          const fallbackController = speakChapterOnline({
            ...sharedSpeakerOptions,
            verses: fallbackVerses.length ? fallbackVerses : remainingVerses,
            onError: handleTerminalError,
          });
          controllerRef.current = fallbackController;
          return fallbackController;
        } catch (fallbackError) {
          handleTerminalError(
            fallbackError?.message || message || 'Online voice playback failed.'
          );
          return null;
        }
      };

      setState((current) => ({
        ...current,
        audioMode: usesOfflinePack ? 'offline' : 'online',
      }));

      let controller;
      try {
        controller = speakChapter({
          ...sharedSpeakerOptions,
          verses: remainingVerses,
          ...(usesOfflinePack ? { preparedPlayback } : {}),
          onProgress: (progress) => {
            const loaded = Number(progress?.loaded);
            const total = Number(progress?.total);
            if (!Number.isFinite(loaded) || !Number.isFinite(total) || total <= 0) return;
            const offlineProgress = Math.min(100, Math.round((loaded / total) * 100));
            setState((current) => (
              requestId === requestIdRef.current
                ? { ...current, offlineProgress }
                : current
            ));
          },
          onError: usesOfflinePack ? startOnlineFallback : handleTerminalError,
        });
      } catch (speakerError) {
        controller = usesOfflinePack
          ? startOnlineFallback(speakerError?.message)
          : null;
        if (!controller && !usesOfflinePack) throw speakerError;
      }
      if (!controller) {
        preparedPlayback?.release();
        return false;
      }
      preparedPlaybackClaimed = usesOfflinePack;

      if (requestId !== requestIdRef.current) {
        controller();
        return false;
      }

      controllerRef.current = controller;
      return true;
    } catch (error) {
      if (!preparedPlaybackClaimed) {
        preparedPlayback?.release();
      }
      if (requestId !== requestIdRef.current) return false;
      controllerRef.current = null;
      setState((current) => ({
        ...current,
        status: 'error',
        error: error.message || 'Speech playback could not start.',
      }));
      return false;
    }
  }, [stop, volume]);

  useEffect(() => {
    playTargetRef.current = playTarget;
  }, [playTarget]);

  useEffect(() => stop, [stop]);

  const pause = useCallback(() => {
    controllerRef.current?.pause?.();
  }, []);

  const resume = useCallback(() => {
    const controller = controllerRef.current;
    if (controller) {
      controller.resume?.();
      return;
    }

    const current = stateRef.current;
    if (current.status === 'paused' && current.translationId && current.bookId) {
      playTargetRef.current?.(
        {
          translationId: current.translationId,
          bookId: current.bookId,
          chapter: current.chapter,
        },
        {
          continuous: current.continuous,
          startVerse: current.verse || 1,
        }
      );
    }
  }, []);

  const togglePause = useCallback(() => {
    if (stateRef.current.status === 'paused') {
      resume();
    } else {
      pause();
    }
  }, [pause, resume]);

  const skipNext = useCallback(() => {
    const current = stateRef.current;
    const nextTarget = getNextBibleChapter(current.bookId, current.chapter);
    if (!nextTarget || !current.translationId) return;
    playTargetRef.current?.({
      translationId: current.translationId,
      ...nextTarget,
    }, { continuous: current.continuous });
  }, []);

  const skipPrevious = useCallback(() => {
    const current = stateRef.current;
    const previousTarget = getPreviousBibleChapter(current.bookId, current.chapter);
    if (!previousTarget || !current.translationId) return;
    playTargetRef.current?.({
      translationId: current.translationId,
      ...previousTarget,
    }, { continuous: current.continuous });
  }, []);

  const setVolume = useCallback((nextVolume) => {
    const normalized = Math.max(0, Math.min(Number(nextVolume), 1));
    setVolumeState(normalized);
    controllerRef.current?.setVolume?.(normalized);
  }, []);

  const value = useMemo(() => {
    const book = state.bookId ? getBookById(state.bookId) : null;
    const translation = state.translationId
      ? getTranslationById(state.translationId)
      : null;
    const isActive = ['loading', 'playing', 'paused'].includes(state.status);

    return {
      ...state,
      bookName: book?.name || '',
      translationLabel: translation?.abbreviation || '',
      isActive,
      isPlaying: state.status === 'playing',
      isPaused: state.status === 'paused',
      isLoading: state.status === 'loading',
      supported: isTextToSpeechSupported(),
      volume,
      start: playTarget,
      pause,
      resume,
      togglePause,
      stop,
      skipNext,
      skipPrevious,
      setVolume,
      hasNext: Boolean(getNextBibleChapter(state.bookId, state.chapter)),
      hasPrevious: Boolean(getPreviousBibleChapter(state.bookId, state.chapter)),
    };
  }, [
    state,
    volume,
    playTarget,
    pause,
    resume,
    togglePause,
    stop,
    skipNext,
    skipPrevious,
    setVolume,
  ]);

  return (
    <ReadAloudContext.Provider value={value}>
      {children}
    </ReadAloudContext.Provider>
  );
}

export function useReadAloud() {
  const context = useContext(ReadAloudContext);
  if (!context) {
    throw new Error('useReadAloud must be used within ReadAloudProvider.');
  }
  return context;
}
