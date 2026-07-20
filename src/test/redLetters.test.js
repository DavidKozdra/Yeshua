import { describe, expect, it } from 'vitest';
import {
  getWordsOfChristSegments,
  hasWordsOfChristVerse,
  supportsPreciseWordsOfChrist,
} from '../utils/redLetters';

function colorAt(segments, needle) {
  return segments.find((segment) => segment.text.includes(needle))?.isRed;
}

describe('precise words-of-Christ rendering', () => {
  it('keeps KJV narration black and Jesus speech red without changing the displayed text', () => {
    const text =
      'And Jesus answering said unto him, Suffer it to be so now: for thus it becometh us to fulfil all righteousness. Then he suffered him.';
    const segments = getWordsOfChristSegments({
      translationId: 'kjv',
      bookId: 'MAT',
      chapter: 3,
      verse: 15,
      text,
    });

    expect(segments.map((segment) => segment.text).join('')).toBe(text);
    expect(colorAt(segments, 'And Jesus answering')).toBe(false);
    expect(colorAt(segments, 'Suffer it to be so now')).toBe(true);
    expect(colorAt(segments, 'Then he suffered him')).toBe(false);
  });

  it('leaves provider-injected WEB footnotes black while restoring red after the note', () => {
    const footnote =
      '3:16 The phrase “only born” is from the Greek word “μονογενη”, which is sometimes translated “only begotten” or “one and only”.';
    const text =
      `For God so loved the world, that he gave his only born${footnote} Son, that whoever believes in him should not perish, but have eternal life.`;
    const segments = getWordsOfChristSegments({
      translationId: 'web',
      bookId: 'JHN',
      chapter: 3,
      verse: 16,
      text,
    });

    expect(segments.map((segment) => segment.text).join('')).toBe(text);
    expect(colorAt(segments, 'For God so loved')).toBe(true);
    expect(colorAt(segments, 'The phrase “only born”')).toBe(false);
    expect(colorAt(segments, 'Son, that whoever')).toBe(true);
  });

  it('fails closed when an installed verse cannot be aligned confidently', () => {
    expect(
      getWordsOfChristSegments({
        translationId: 'web',
        bookId: 'JHN',
        chapter: 3,
        verse: 16,
        text: 'This text is from an unrelated edition.',
      })
    ).toBeNull();
  });

  it('advertises only translations backed by precise edition data', () => {
    expect(supportsPreciseWordsOfChrist('kjv')).toBe(true);
    expect(supportsPreciseWordsOfChrist('web')).toBe(true);
    expect(supportsPreciseWordsOfChrist('webus')).toBe(true);
    expect(supportsPreciseWordsOfChrist('webbe')).toBe(true);
    expect(supportsPreciseWordsOfChrist('asv')).toBe(false);
    expect(hasWordsOfChristVerse('MAT', 3, 15, 'webbe')).toBe(true);
    expect(hasWordsOfChristVerse('GEN', 1, 1, 'webbe')).toBe(false);
  });
});
