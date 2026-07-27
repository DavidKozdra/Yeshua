import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchChapter: vi.fn(async () => [{ verse: 1, text: 'Next chapter.' }]),
  prepareOfflineAudioPlayback: vi.fn(() => ({
    audio: {},
    ready: Promise.resolve(true),
    release: vi.fn(),
  })),
  prepareOnlineSpeechPlayback: vi.fn(() => true),
  speakChapterOffline: vi.fn(),
  speakChapterOnline: vi.fn(),
}));

vi.mock('../utils/api', () => ({
  fetchChapter: mocks.fetchChapter,
}));

vi.mock('../utils/offlineTts', () => ({
  isOnlineTextToSpeechSupported: () => true,
  isOfflineTextToSpeechSupported: () => true,
  isTextToSpeechSupported: () => true,
  isOfflineVoiceInstalled: async () => true,
  prepareOfflineAudioPlayback: mocks.prepareOfflineAudioPlayback,
  prepareOnlineSpeechPlayback: mocks.prepareOnlineSpeechPlayback,
  speakChapterOffline: mocks.speakChapterOffline,
  speakChapterOnline: mocks.speakChapterOnline,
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
      <output>{`${player.audioMode || 'none'}:${player.status}`}</output>
    </>
  );
}

describe('mobile read-aloud fallback', () => {
  let container;
  let root;

  beforeEach(() => {
    mocks.fetchChapter.mockClear();
    mocks.prepareOfflineAudioPlayback.mockClear();
    mocks.prepareOnlineSpeechPlayback.mockClear();
    mocks.speakChapterOffline.mockReset();
    mocks.speakChapterOnline.mockReset();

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
    expect(mocks.prepareOnlineSpeechPlayback).toHaveBeenCalledOnce();
    expect(mocks.speakChapterOnline.mock.calls[0][0].verses[0].verse).toBe(17);
    expect(container.querySelector('output').textContent).toBe('online:playing');
  });
});
