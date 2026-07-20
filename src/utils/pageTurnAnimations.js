/** Reader chapter-transition choices shared by settings, persistence, and CSS. */

export const DEFAULT_PAGE_TURN_ANIMATION = 'classic';

export const PAGE_TURN_ANIMATION_OPTIONS = [
  { value: 'classic', label: 'Classic Page Turn' },
  { value: 'slide', label: 'Smooth Slide' },
  { value: 'fade', label: 'Soft Fade' },
  { value: 'zoom', label: 'Gentle Zoom' },
  { value: 'lift', label: 'Vertical Lift' },
];

const PAGE_TURN_ANIMATION_VALUES = new Set(
  PAGE_TURN_ANIMATION_OPTIONS.map((option) => option.value)
);

export function normalizePageTurnAnimation(value) {
  return PAGE_TURN_ANIMATION_VALUES.has(value) ? value : DEFAULT_PAGE_TURN_ANIMATION;
}
