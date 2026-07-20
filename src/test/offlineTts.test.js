import { beforeEach, describe, expect, it, vi } from 'vitest';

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
  isOfflineTextToSpeechSupported,
  speakChapterOffline,
} from '../utils/offlineTts';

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
  beforeEach(() => {
    predict.mockClear();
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
    expect(FakeAudio.instance.play).toHaveBeenCalledOnce();

    controller();
    expect(FakeAudio.instance.pause).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:verse-audio');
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
});
