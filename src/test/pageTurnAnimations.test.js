import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAGE_TURN_ANIMATION,
  PAGE_TURN_ANIMATION_OPTIONS,
  normalizePageTurnAnimation,
} from '../utils/pageTurnAnimations';

describe('page turn animation settings', () => {
  it('offers the existing classic turn plus four new choices', () => {
    expect(PAGE_TURN_ANIMATION_OPTIONS.map((option) => option.value)).toEqual([
      'classic',
      'slide',
      'fade',
      'zoom',
      'lift',
    ]);
  });

  it('uses classic as the default and rejects invalid imported values', () => {
    expect(DEFAULT_PAGE_TURN_ANIMATION).toBe('classic');
    expect(normalizePageTurnAnimation('slide')).toBe('slide');
    expect(normalizePageTurnAnimation('unknown')).toBe('classic');
    expect(normalizePageTurnAnimation()).toBe('classic');
  });
});
