/**
 * Words-of-Christ ("red letter") segmentation utilities.
 *
 * Splits verse text into runs flagged as spoken by Jesus so the reader can render
 * those portions in a distinct color. Precise translations use edition-specific
 * source text and publisher USFM `\\wj` spans. Other translations can optionally
 * fall back to a quote/speaker heuristic. Output is a list of { text, isRed }
 * segments, and precise matching fails closed instead of coloring uncertain text.
 */

import kjvRedLetters from '../data/kjv-red-letters.json';
import webRedLetters from '../data/web-red-letters.json';
import webbeRedLetters from '../data/webbe-red-letters.json';

const MARKER_PATTERN = /\*([a-z]+)$/i;
const PILCROW_PREFIX = '¶ ';
const PRECISE_DATASETS = {
  web: webRedLetters.verses,
  webus: webRedLetters.verses,
  webbe: webbeRedLetters.verses,
};
const PRECISE_TRANSLATION_IDS = new Set(['kjv', ...Object.keys(PRECISE_DATASETS)]);
const ALIGNMENT_MINIMUM_COVERAGE = 0.95;
const ALIGNMENT_TOKEN_PATTERN = /[\p{L}\p{M}]+(?:[’'][\p{L}\p{M}]+)*|\p{N}+|[^\p{L}\p{M}\p{N}\s]/gu;
const OPENING_QUOTES = new Set(['“', '„', '«', '‹', '「', '『']);
const CLOSING_QUOTES = new Set(['”', '»', '›', '」', '』']);
const TOGGLE_QUOTES = new Set(['"']);
const JESUS_SPEAKER_PATTERN =
  /\b(jesus|yeshua|yahshua|christ|messiah)\b[\s,;:()-]*(said|says|saith|answered|answers|replied|replies|responded|responds|cried|cries|spoke|speaks|declared|declares|asked|asks|told|tells|commanded|commands|began|begins|continued|continues|called|calls|warned|warns|promised|promises)\b/i;

function parseMarkedTokens(markedText) {
  return String(markedText)
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const match = token.match(MARKER_PATTERN);
      const markers = match?.[1] || '';
      return {
        text: token.replace(MARKER_PATTERN, ''),
        isRed: markers.includes('r'),
      };
    });
}

function collapseSegments(segments) {
  const collapsed = [];

  for (const segment of segments) {
    if (!segment.text) continue;

    const lastSegment = collapsed[collapsed.length - 1];
    if (lastSegment && lastSegment.isRed === segment.isRed) {
      lastSegment.text += segment.text;
      continue;
    }

    collapsed.push({ ...segment });
  }

  return collapsed;
}

function markedKjvToRecord(markedText) {
  const tokens = parseMarkedTokens(markedText);
  let text = '';
  const spans = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    const start = text.length;
    text += `${index === 0 ? '' : ' '}${token.text}`;
    if (token.isRed) spans.push([start, text.length]);
  }

  return { text, spans };
}

function getPreciseRecord(translationId, verseKey) {
  if (translationId === 'kjv') {
    const markedText = kjvRedLetters[verseKey];
    return markedText ? markedKjvToRecord(markedText) : null;
  }

  return PRECISE_DATASETS[translationId]?.[verseKey] || null;
}

function isOffsetRed(offset, spans) {
  return spans.some(([start, end]) => offset >= start && offset < end);
}

function segmentsFromMask(text, redMask) {
  if (!text || !redMask.some(Boolean)) return null;

  const segments = [];
  let start = 0;
  let isRed = redMask[0] || false;

  for (let index = 1; index <= text.length; index += 1) {
    const nextIsRed = index < text.length ? redMask[index] || false : !isRed;
    if (index < text.length && nextIsRed === isRed) continue;
    segments.push({ text: text.slice(start, index), isRed });
    start = index;
    isRed = nextIsRed;
  }

  return collapseSegments(segments);
}

function segmentsFromExactSpans(text, spans) {
  const redMask = Array(text.length).fill(false);
  for (const [start, end] of spans) {
    for (let offset = start; offset < end; offset += 1) redMask[offset] = true;
  }
  return segmentsFromMask(text, redMask);
}

function tokenizeForAlignment(text) {
  return Array.from(text.matchAll(ALIGNMENT_TOKEN_PATTERN), (match) => ({
    start: match.index,
    end: match.index + match[0].length,
    value: match[0].toLocaleLowerCase().replaceAll('’', "'"),
  }));
}

function buildTokenAlignment(sourceTokens, targetTokens) {
  const anchoredMatches = [];
  let prefixLength = 0;
  while (
    prefixLength < sourceTokens.length &&
    prefixLength < targetTokens.length &&
    sourceTokens[prefixLength].value === targetTokens[prefixLength].value
  ) {
    anchoredMatches.push({ sourceIndex: prefixLength, targetIndex: prefixLength });
    prefixLength += 1;
  }

  let suffixLength = 0;
  while (
    suffixLength < sourceTokens.length - prefixLength &&
    suffixLength < targetTokens.length - prefixLength &&
    sourceTokens[sourceTokens.length - suffixLength - 1].value ===
      targetTokens[targetTokens.length - suffixLength - 1].value
  ) {
    suffixLength += 1;
  }

  const sourceMiddle = sourceTokens.slice(prefixLength, sourceTokens.length - suffixLength);
  const targetMiddle = targetTokens.slice(prefixLength, targetTokens.length - suffixLength);
  const rows = Array.from(
    { length: sourceMiddle.length + 1 },
    () => new Uint16Array(targetMiddle.length + 1)
  );

  for (let sourceIndex = 1; sourceIndex <= sourceMiddle.length; sourceIndex += 1) {
    for (let targetIndex = 1; targetIndex <= targetMiddle.length; targetIndex += 1) {
      rows[sourceIndex][targetIndex] =
        sourceMiddle[sourceIndex - 1].value === targetMiddle[targetIndex - 1].value
          ? rows[sourceIndex - 1][targetIndex - 1] + 1
          : Math.max(rows[sourceIndex - 1][targetIndex], rows[sourceIndex][targetIndex - 1]);
    }
  }

  const middleMatches = [];
  let sourceIndex = sourceMiddle.length;
  let targetIndex = targetMiddle.length;
  while (sourceIndex > 0 && targetIndex > 0) {
    if (sourceMiddle[sourceIndex - 1].value === targetMiddle[targetIndex - 1].value) {
      middleMatches.push({
        sourceIndex: prefixLength + sourceIndex - 1,
        targetIndex: prefixLength + targetIndex - 1,
      });
      sourceIndex -= 1;
      targetIndex -= 1;
    } else if (rows[sourceIndex - 1][targetIndex] >= rows[sourceIndex][targetIndex - 1]) {
      sourceIndex -= 1;
    } else {
      targetIndex -= 1;
    }
  }

  anchoredMatches.push(...middleMatches.reverse());
  for (let offset = suffixLength; offset > 0; offset -= 1) {
    anchoredMatches.push({
      sourceIndex: sourceTokens.length - offset,
      targetIndex: targetTokens.length - offset,
    });
  }

  return anchoredMatches;
}

function alignPreciseRecord(record, displayText) {
  if (!record?.text || !record.spans?.length || !displayText) return null;
  if (record.text === displayText) return segmentsFromExactSpans(displayText, record.spans);

  const sourceTokens = tokenizeForAlignment(record.text);
  const targetTokens = tokenizeForAlignment(displayText);
  if (!sourceTokens.length || !targetTokens.length) return null;

  const matches = buildTokenAlignment(sourceTokens, targetTokens);
  if (matches.length / sourceTokens.length < ALIGNMENT_MINIMUM_COVERAGE) return null;

  const redMask = Array(displayText.length).fill(false);
  for (const match of matches) {
    const sourceToken = sourceTokens[match.sourceIndex];
    if (!isOffsetRed(sourceToken.start, record.spans)) continue;
    const targetToken = targetTokens[match.targetIndex];
    for (let offset = targetToken.start; offset < targetToken.end; offset += 1) {
      redMask[offset] = true;
    }
  }

  for (let index = 1; index < matches.length; index += 1) {
    const previous = matches[index - 1];
    const current = matches[index];
    if (current.sourceIndex !== previous.sourceIndex + 1) continue;
    if (current.targetIndex !== previous.targetIndex + 1) continue;

    const sourceGapStart = sourceTokens[previous.sourceIndex].end;
    const sourceGapEnd = sourceTokens[current.sourceIndex].start;
    if (!isOffsetRed(sourceTokens[previous.sourceIndex].start, record.spans)) continue;
    if (!isOffsetRed(sourceTokens[current.sourceIndex].start, record.spans)) continue;
    const sourceGapIsRed = Array.from(
      { length: Math.max(0, sourceGapEnd - sourceGapStart) },
      (_, offset) => sourceGapStart + offset
    ).every((offset) => isOffsetRed(offset, record.spans));
    if (!sourceGapIsRed) continue;

    const targetGapStart = targetTokens[previous.targetIndex].end;
    const targetGapEnd = targetTokens[current.targetIndex].start;
    for (let offset = targetGapStart; offset < targetGapEnd; offset += 1) {
      redMask[offset] = true;
    }
  }

  return segmentsFromMask(displayText, redMask);
}

function hasQuoteMarker(text) {
  for (const char of text) {
    if (OPENING_QUOTES.has(char) || CLOSING_QUOTES.has(char) || TOGGLE_QUOTES.has(char)) {
      return true;
    }
  }

  return false;
}

function normalizeSpeakerContext(text) {
  return text
    .toLowerCase()
    .replace(/[{}[\]().!?]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isQuoteAttributedToJesus(textBeforeQuote, quoteStartIndex) {
  if (quoteStartIndex === 0) {
    return true;
  }

  const context = normalizeSpeakerContext(textBeforeQuote.slice(-120));
  return JESUS_SPEAKER_PATTERN.test(context);
}

function getQuotedTextSegments(text) {
  if (!text || !hasQuoteMarker(text)) {
    return null;
  }

  const hasPilcrowPrefix = text.startsWith(PILCROW_PREFIX);
  const verseText = hasPilcrowPrefix ? text.slice(PILCROW_PREFIX.length) : text;
  const segments = hasPilcrowPrefix ? [{ text: PILCROW_PREFIX, isRed: false }] : [];
  let insideQuote = false;
  let segmentStart = 0;
  let sawRedSegment = false;
  let sawNonRedSegment = false;
  let currentQuoteIsRed = false;

  for (let index = 0; index < verseText.length; index += 1) {
    const char = verseText[index];
    const isOpeningQuote = OPENING_QUOTES.has(char);
    const isClosingQuote = CLOSING_QUOTES.has(char);
    const isToggleQuote = TOGGLE_QUOTES.has(char);

    if (!isOpeningQuote && !isClosingQuote && !isToggleQuote) {
      continue;
    }

    if (isOpeningQuote || (isToggleQuote && !insideQuote)) {
      if (segmentStart < index) {
        segments.push({
          text: verseText.slice(segmentStart, index),
          isRed: false,
        });
        sawNonRedSegment = true;
      }

      insideQuote = true;
      currentQuoteIsRed = isQuoteAttributedToJesus(verseText.slice(0, index), index);
      segmentStart = index;
      continue;
    }

    if (!insideQuote) {
      insideQuote = true;
      currentQuoteIsRed = isQuoteAttributedToJesus(verseText.slice(0, index), index);
    }

    segments.push({
      text: verseText.slice(segmentStart, index + 1),
      isRed: currentQuoteIsRed,
    });
    if (currentQuoteIsRed) {
      sawRedSegment = true;
    } else {
      sawNonRedSegment = true;
    }
    insideQuote = false;
    currentQuoteIsRed = false;
    segmentStart = index + 1;
  }

  if (segmentStart < verseText.length) {
    segments.push({
      text: verseText.slice(segmentStart),
      isRed: insideQuote ? currentQuoteIsRed : false,
    });
    if (insideQuote && currentQuoteIsRed) {
      sawRedSegment = true;
    } else {
      sawNonRedSegment = true;
    }
  }

  if (!sawRedSegment) {
    return null;
  }

  if (!sawNonRedSegment) {
    return collapseSegments(segments);
  }

  return collapseSegments(segments);
}

function getVerseKey(bookId, chapter, verse) {
  return `${bookId}:${chapter}:${verse}`;
}

/**
 * Reports whether the precise red-letter dataset contains an entry for a verse.
 * @param {string} bookId The book identifier (e.g. 'MAT').
 * @param {number} chapter The chapter number.
 * @param {number} verse The verse number.
 * @returns {boolean} True if marked words-of-Christ data exists for the verse.
 */
export function hasWordsOfChristVerse(bookId, chapter, verse, translationId = 'kjv') {
  const verseKey = getVerseKey(bookId, chapter, verse);
  if (translationId === 'kjv') return Object.hasOwn(kjvRedLetters, verseKey);
  return Object.hasOwn(PRECISE_DATASETS[translationId] || {}, verseKey);
}

/**
 * Indicates whether a translation has precise per-word words-of-Christ markers.
 * @param {string} translationId The translation identifier.
 * @returns {boolean} True if precise marking is available.
 */
export function supportsPreciseWordsOfChrist(translationId) {
  return PRECISE_TRANSLATION_IDS.has(translationId);
}

/**
 * Builds the colored/uncolored segments for a verse's words of Christ.
 *
 * For translations with precise markers, aligns the marker tokens to the current
 * display text. Otherwise, when allowVerseFallback is set, derives segments from
 * quotation marks (attributing quotes to Jesus via speaker heuristics) or marks
 * the whole verse red. Returns null when no red-letter data applies.
 * @param {Object} params Lookup and rendering inputs.
 * @param {string} params.translationId The active translation identifier.
 * @param {string} params.bookId The book identifier.
 * @param {number} params.chapter The chapter number.
 * @param {number} params.verse The verse number.
 * @param {string} params.text The verse text as displayed.
 * @param {boolean} [params.allowVerseFallback=false] Enable the heuristic fallback
 *   for translations without precise markers.
 * @returns {Array<{text: string, isRed: boolean}>|null} Collapsed segments, or null
 *   when the verse has no words of Christ to highlight.
 */
export function getWordsOfChristSegments({
  translationId,
  bookId,
  chapter,
  verse,
  text,
  allowVerseFallback = false,
}) {
  const verseKey = getVerseKey(bookId, chapter, verse);
  const verseText = typeof text === 'string' ? text : '';

  if (supportsPreciseWordsOfChrist(translationId)) {
    return alignPreciseRecord(getPreciseRecord(translationId, verseKey), verseText);
  }

  if (!Object.hasOwn(kjvRedLetters, verseKey)) return null;

  if (!supportsPreciseWordsOfChrist(translationId)) {
    if (!allowVerseFallback) {
      return null;
    }

    if (hasQuoteMarker(verseText)) {
      return getQuotedTextSegments(verseText);
    }

    return [{ text: verseText, isRed: true }];
  }

  return null;
}
