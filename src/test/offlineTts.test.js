import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const predict = vi.fn(async () => new Blob(['wav'], { type: 'audio/x-wav' }));

vi.mock('@mintplex-labs/piper-tts-web', () => ({
  TtsSession: {
    create: vi.fn(async () => ({ predict })),
  },
  stored: vi.fn(async () => ['en_US-lessac-low']),
  download: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
}));

import {
  installOfflineVoice,
  isMobileBrowser,
  isNetworkOnline,
  isOnlineTextToSpeechSupported,
  isOfflineTextToSpeechSupported,
  isOfflineVoiceInstalled,
  speakChapterOnline,
  speakChapterOffline,
} from '../utils/offlineTts';

const DEFAULT_USER_AGENT = navigator.userAgent;

class FakeAudio {
  constructor() {
    FakeAudio.instance = this;
    this.src = '';
    this.volume = 1;
    this.playbackRate = 1;
    this.play = vi.fn(async () => {});
    this.pause = vi.fn();
    this.load = vi.fn();
    this.removeAttribute = vi.fn(() => { this.src = ''; });
  }
}

describe('offline Piper read aloud', () => {
  let runtimeCache;

  beforeEach(() => {
    predict.mockReset();
    predict.mockResolvedValue(new Blob(['wav'], { type: 'audio/x-wav' }));
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: DEFAULT_USER_AGENT,
    });
    Object.defineProperty(window, 'Audio', { configurable: true, value: FakeAudio });
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: { getDirectory: vi.fn() },
    });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      value: vi.fn(() => 'blob:verse-audio'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      value: vi.fn(),
    });
    runtimeCache = {
      match: vi.fn(async () => undefined),
      put: vi.fn(async () => {}),
    };
    vi.stubGlobal('caches', {
      open: vi.fn(async () => runtimeCache),
      delete: vi.fn(async () => true),
    });
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      clone: () => ({ ok: true }),
    })));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses Piper-generated WAV audio and tracks the active verse', async () => {
    const onVerseStart = vi.fn();
    const controller = speakChapterOffline({
      bookName: 'Genesis',
      chapter: 1,
      verses: [{ verse: 1, text: 'In the beginning.' }],
      onVerseStart,
    });

    await vi.waitFor(() => expect(onVerseStart).toHaveBeenCalledWith(1));
    expect(predict).toHaveBeenCalledWith('Genesis 1, verse 1. In the beginning.');
    expect(FakeAudio.instance.src).toBe('blob:verse-audio');
    // The first play unlocks this exact element for iOS; the second starts the
    // generated verse after the asynchronous Piper prediction finishes.
    expect(FakeAudio.instance.play).toHaveBeenCalledTimes(2);

    controller();
    expect(FakeAudio.instance.pause).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:verse-audio');
  });

  it('detects a mobile browser and disables the Piper path', () => {
    Object.defineProperty(navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile',
    });

    expect(isMobileBrowser()).toBe(true);
    expect(isOfflineTextToSpeechSupported()).toBe(false);
  });

  it('reports the browser network state', () => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });

    expect(isNetworkOnline()).toBe(false);

    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    });
    expect(isNetworkOnline()).toBe(true);
  });

  it('reports support without consulting speechSynthesis', () => {
    const speechGetter = vi.fn(() => {
      throw new Error('Web Speech API must not be read');
    });
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      get: speechGetter,
    });

    expect(isOfflineTextToSpeechSupported()).toBe(true);
    expect(speechGetter).not.toHaveBeenCalled();
  });

  it('fails a stalled Piper generation instead of preparing forever', async () => {
    vi.useFakeTimers();
    predict.mockImplementationOnce(() => new Promise(() => {}));
    const onError = vi.fn();

    speakChapterOffline({
      bookName: 'John',
      chapter: 3,
      verses: [{ verse: 16, text: 'For God so loved the world.' }],
      onError,
    });

    await vi.advanceTimersByTimeAsync(12000);
    expect(onError).toHaveBeenCalledWith('The offline voice took too long to prepare.');
    vi.useRealTimers();
  });

  it('installs every runtime and verifies synthesis before reporting ready', async () => {
    const phases = [];

    await installOfflineVoice(undefined, ({ phase }) => phases.push(phase));

    expect(fetch).toHaveBeenCalledTimes(6);
    expect(runtimeCache.put).toHaveBeenCalledTimes(6);
    expect(predict).toHaveBeenCalledWith('Offline audio is ready.');
    expect(phases.at(-1)).toBe('complete');
  });

  it('only reports offline-ready when model, config, and every runtime exist', async () => {
    const getFileHandle = vi.fn(async () => ({
      getFile: vi.fn(async () => ({ size: 1024 })),
    }));
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        getDirectory: vi.fn(async () => ({
          getDirectoryHandle: vi.fn(async () => ({ getFileHandle })),
        })),
      },
    });
    runtimeCache.match.mockResolvedValue({ ok: true });

    await expect(isOfflineVoiceInstalled()).resolves.toBe(true);
    expect(getFileHandle).toHaveBeenCalledTimes(2);
    expect(runtimeCache.match).toHaveBeenCalledTimes(6);
  });

  it('reads through the browser voice service as a fallback', () => {
    class FakeUtterance {
      constructor(text) {
        this.text = text;
      }
    }
    const synthesis = {
      speak: vi.fn((utterance) => {
        utterance.onstart?.();
      }),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: FakeUtterance,
    });
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: synthesis,
    });

    const onVerseStart = vi.fn();
    const controller = speakChapterOnline({
      bookName: 'John',
      chapter: 3,
      verses: [{ verse: 16, text: 'For God so loved the world.' }],
      onVerseStart,
    });

    expect(isOnlineTextToSpeechSupported()).toBe(true);
    expect(synthesis.speak).toHaveBeenCalledOnce();
    expect(synthesis.speak.mock.calls[0][0].text).toBe(
      'John 3, verse 16. For God so loved the world.'
    );
    expect(onVerseStart).toHaveBeenCalledWith(16);

    controller.pause();
    controller.resume();
    controller();
    expect(synthesis.pause).toHaveBeenCalledOnce();
    expect(synthesis.resume).toHaveBeenCalledOnce();
    expect(synthesis.cancel).toHaveBeenCalledOnce();
  });

  it('fails a browser voice that never starts instead of preparing forever', async () => {
    vi.useFakeTimers();
    class FakeUtterance {
      constructor(text) {
        this.text = text;
      }
    }
    const synthesis = {
      speak: vi.fn(),
      cancel: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    };
    Object.defineProperty(window, 'SpeechSynthesisUtterance', {
      configurable: true,
      value: FakeUtterance,
    });
    Object.defineProperty(window, 'speechSynthesis', {
      configurable: true,
      value: synthesis,
    });
    const onError = vi.fn();

    speakChapterOnline({
      bookName: 'John',
      chapter: 3,
      verses: [{ verse: 16, text: 'For God so loved the world.' }],
      onError,
    });

    await vi.advanceTimersByTimeAsync(10000);
    expect(onError).toHaveBeenCalledWith(
      'The browser voice did not start. Please try again.'
    );
    expect(synthesis.cancel).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
});
