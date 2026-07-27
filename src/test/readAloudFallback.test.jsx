import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  mobileBrowser: false,
  networkOnline: true,
  textToSpeechEngine: 'offline',
  fetchChapter: vi.fn(async () => [{ verse: 1, text: 'Next chapter.' }]),
  prepareOfflineAudioPlayback: vi.fn(() => ({
    audio: {},
    ready: Promise.resolve(true),
    release: vi.fn(),
  })),
  prepareOnlineSpeechPlayback: vi.fn(() => true),
  speakChapterOffline: vi.fn(),
  speakChapterOnline: vi.fn(),
  isOfflineVoiceInstalled: vi.fn(async () => true),
}));

vi.mock('../utils/api', () => ({
  fetchChapter: mocks.fetchChapter,
}));

vi.mock('../utils/offlineTts', () => ({
  isMobileBrowser: () => mocks.mobileBrowser,
  isNetworkOnline: () => mocks.networkOnline,
  isOnlineTextToSpeechSupported: () => true,
  isOfflineTextToSpeechSupported: () => !mocks.mobileBrowser,
  isTextToSpeechSupported: () => true,
  isOfflineVoiceInstalled: mocks.isOfflineVoiceInstalled,
  prepareOfflineAudioPlayback: mocks.prepareOfflineAudioPlayback,
  prepareOnlineSpeechPlayback: mocks.prepareOnlineSpeechPlayback,
  speakChapterOffline: mocks.speakChapterOffline,
  speakChapterOnline: mocks.speakChapterOnline,
}));

vi.mock('../hooks/useAppSettings', () => ({
  useAppSettings: () => ({
    textToSpeechEngine: mocks.textToSpeechEngine,
    textToSpeechRate: 1,
    announceChapterNumbers: true,
    announceVerseNumbers: true,
  }),
}));

import {
  ReadAloudProvider,
  useReadAloud,
} from '../components/ReadAloudProvider';

function Harness() {
  const player = useReadAloud();

  return (
    <>
      <button
        type="button"
        onClick={() => player.start(
          { translationId: 'kjv', bookId: 'JHN', chapter: 3 },
          {
            continuous: false,
            startVerse: 16,
            verses: [
              { verse: 16, text: 'For God so loved the world.' },
              { verse: 17, text: 'For God sent not his Son to condemn the world.' },
            ],
          }
        )}
      >
        Read
      </button>
      <output>{`${player.audioMode || 'none'}:${player.status}:${player.error}`}</output>
    </>
  );
}

describe('mobile read-aloud fallback', () => {
  let container;
  let root;

  beforeEach(() => {
    mocks.mobileBrowser = false;
    mocks.networkOnline = true;
    mocks.textToSpeechEngine = 'offline';
    mocks.fetchChapter.mockClear();
    mocks.prepareOfflineAudioPlayback.mockClear();
    mocks.prepareOnlineSpeechPlayback.mockClear();
    mocks.speakChapterOffline.mockReset();
    mocks.speakChapterOnline.mockReset();
    mocks.isOfflineVoiceInstalled.mockReset();
    mocks.isOfflineVoiceInstalled.mockResolvedValue(true);

    mocks.speakChapterOffline.mockImplementation((options) => {
      const controller = vi.fn();
      options.onVerseStart(17);
      queueMicrotask(() => {
        options.onError('The generated verse audio could not be played.');
      });
      return controller;
    });
    mocks.speakChapterOnline.mockImplementation((options) => {
      const controller = vi.fn();
      options.onVerseStart(options.verses[0].verse);
      return controller;
    });

    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    container.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  });

  it('continues from the failed verse using online browser speech', async () => {
    await act(async () => {
      root.render(
        <ReadAloudProvider>
          <Harness />
        </ReadAloudProvider>
      );
    });
    await act(async () => {
      container.querySelector('button').click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await vi.waitFor(() => expect(mocks.speakChapterOnline).toHaveBeenCalledOnce());
    expect(mocks.prepareOnlineSpeechPlayback).not.toHaveBeenCalled();
    expect(mocks.speakChapterOnline.mock.calls[0][0].verses[0].verse).toBe(17);
    expect(container.querySelector('output').textContent).toBe('online:playing:');
  });

  it('uses browser speech directly on an online mobile browser', async () => {
    mocks.mobileBrowser = true;
    mocks.speakChapterOffline.mockImplementation(() => {
      throw new Error('Piper must not run on mobile');
    });

    await act(async () => {
      root.render(
        <ReadAloudProvider>
          <Harness />
        </ReadAloudProvider>
      );
    });
    await act(async () => {
      container.querySelector('button').click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mocks.speakChapterOffline).not.toHaveBeenCalled();
    expect(mocks.prepareOfflineAudioPlayback).not.toHaveBeenCalled();
    expect(mocks.speakChapterOnline).toHaveBeenCalledOnce();
    expect(container.querySelector('output').textContent).toBe('online:playing:');
  });

  it('uses browser speech by default on desktop without checking Piper', async () => {
    mocks.textToSpeechEngine = 'browser';

    await act(async () => {
      root.render(
        <ReadAloudProvider>
          <Harness />
        </ReadAloudProvider>
      );
    });
    await act(async () => {
      container.querySelector('button').click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mocks.isOfflineVoiceInstalled).not.toHaveBeenCalled();
    expect(mocks.prepareOfflineAudioPlayback).not.toHaveBeenCalled();
    expect(mocks.prepareOnlineSpeechPlayback).not.toHaveBeenCalled();
    expect(mocks.speakChapterOnline).toHaveBeenCalledOnce();
    expect(mocks.speakChapterOffline).not.toHaveBeenCalled();
  });

  it('falls back to browser speech when the Piper readiness check stalls', async () => {
    vi.useFakeTimers();
    mocks.isOfflineVoiceInstalled.mockImplementation(() => new Promise(() => {}));

    await act(async () => {
      root.render(
        <ReadAloudProvider>
          <Harness />
        </ReadAloudProvider>
      );
    });
    await act(async () => {
      container.querySelector('button').click();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(3000);
    });

    expect(mocks.isOfflineVoiceInstalled).toHaveBeenCalledOnce();
    expect(mocks.speakChapterOffline).not.toHaveBeenCalled();
    expect(mocks.speakChapterOnline).toHaveBeenCalledOnce();
  });

  it('warns and does not start either voice while mobile is offline', async () => {
    mocks.mobileBrowser = true;
    mocks.networkOnline = false;

    await act(async () => {
      root.render(
        <ReadAloudProvider>
          <Harness />
        </ReadAloudProvider>
      );
    });
    await act(async () => {
      container.querySelector('button').click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(mocks.fetchChapter).not.toHaveBeenCalled();
    expect(mocks.speakChapterOffline).not.toHaveBeenCalled();
    expect(mocks.speakChapterOnline).not.toHaveBeenCalled();
    expect(container.querySelector('output').textContent).toContain(
      'none:error:Read aloud on mobile requires an internet connection.'
    );
  });
});
