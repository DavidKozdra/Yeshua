#!/usr/bin/env node

/**
 * Extract exact Words-of-Jesus spans from an authoritative USFM directory.
 *
 * Usage:
 *   node scripts/extract-usfm-red-letters.cjs <translation-id> <revision> <usfm-dir> <output-json>
 *
 * The source text and red spans are emitted together. Footnotes, cross
 * references, study annotations, and Strong's attributes are excluded from
 * the display text. Runtime code aligns this authoritative text to the exact
 * installed edition and fails closed when it cannot do so confidently.
 */

const fs = require('node:fs');
const path = require('node:path');

const [, , translationId, revision, sourceDirectory, outputPath] = process.argv;
if (!translationId || !revision || !sourceDirectory || !outputPath) {
  console.error(
    'Usage: node scripts/extract-usfm-red-letters.cjs <translation-id> <revision> <usfm-dir> <output-json>'
  );
  process.exit(1);
}

const BLOCK_MARKERS = ['f', 'fe', 'x', 'fig', 'va', 'vp'];
const SOURCE_URLS = {
  web: 'https://ebible.org/Scriptures/eng-web_usfm.zip',
  webbe: 'https://ebible.org/Scriptures/eng-webbe_usfm.zip',
};

function removeBlocks(value) {
  let result = value;
  for (const marker of BLOCK_MARKERS) {
    const pattern = new RegExp(`\\\\${marker}\\s[\\s\\S]*?\\\\${marker}\\*`, 'g');
    result = result.replace(pattern, '');
  }
  return result;
}

function unwrapWords(value) {
  let previous;
  let result = value;
  const wordPattern = /\\\+?w\s+([^|\\]*?)(?:\|[^\\]*?)?\\\+?w\*/g;
  do {
    previous = result;
    result = result.replace(wordPattern, '$1');
  } while (result !== previous);
  return result;
}

function collapseCharacters(characters) {
  const output = [];
  let pendingSpace = false;
  let pendingSpaceIsRed = false;

  for (const character of characters) {
    if (/\s/u.test(character.text)) {
      if (output.length) {
        pendingSpace = true;
        pendingSpaceIsRed ||= character.isRed;
      }
      continue;
    }

    if (pendingSpace) {
      output.push({ text: ' ', isRed: pendingSpaceIsRed || character.isRed });
      pendingSpace = false;
      pendingSpaceIsRed = false;
    }
    output.push(character);
  }

  return output;
}

function parseVerse(rawVerse) {
  const value = unwrapWords(removeBlocks(rawVerse));
  const characters = [];
  let isRed = false;
  let index = 0;

  while (index < value.length) {
    if (value.startsWith('\\wj*', index)) {
      isRed = false;
      index += 4;
      continue;
    }
    if (value.startsWith('\\wj', index)) {
      isRed = true;
      index += 3;
      continue;
    }
    if (value[index] === '\\') {
      const marker = value.slice(index).match(/^\\\+?[a-z][a-z0-9-]*\*?/i);
      if (marker) {
        index += marker[0].length;
        continue;
      }
    }

    characters.push({ text: value[index], isRed });
    index += 1;
  }

  const collapsed = collapseCharacters(characters);
  const text = collapsed.map((character) => character.text).join('').trim();
  const spans = [];
  let spanStart = null;

  for (let offset = 0; offset < collapsed.length; offset += 1) {
    if (collapsed[offset].isRed && spanStart == null) spanStart = offset;
    if (!collapsed[offset].isRed && spanStart != null) {
      spans.push([spanStart, offset]);
      spanStart = null;
    }
  }
  if (spanStart != null) spans.push([spanStart, text.length]);

  return { text, spans };
}

function parseFile(filePath, records) {
  const content = fs.readFileSync(filePath, 'utf8').replace(/\r\n?/g, '\n');
  const bookId = content.match(/^\\id\s+([A-Z0-9]{3})\b/m)?.[1];
  if (!bookId) return;

  let chapter = null;
  let verseNumber = null;
  let verseLines = [];

  function flushVerse() {
    if (!chapter || !verseNumber || !verseLines.length) return;
    const parsed = parseVerse(verseLines.join(' '));
    if (parsed.text && parsed.spans.length) {
      records[`${bookId}:${chapter}:${verseNumber}`] = parsed;
    }
  }

  for (const line of content.split('\n')) {
    const chapterMatch = line.match(/^\\c\s+(\d+)/);
    if (chapterMatch) {
      flushVerse();
      chapter = Number(chapterMatch[1]);
      verseNumber = null;
      verseLines = [];
      continue;
    }

    const verseMatch = line.match(/^\\v\s+(\d+)[a-z]?\s*(.*)$/i);
    if (verseMatch) {
      flushVerse();
      verseNumber = Number(verseMatch[1]);
      verseLines = [verseMatch[2]];
      continue;
    }

    if (verseNumber && line && !/^\\(?:s|ms|r|d|cl|cp)\b/.test(line)) {
      verseLines.push(line);
    }
  }
  flushVerse();
}

const records = {};
const files = fs
  .readdirSync(sourceDirectory)
  .filter((file) => /\.usfm$/i.test(file))
  .sort();

for (const file of files) {
  parseFile(path.join(sourceDirectory, file), records);
}

for (const [key, record] of Object.entries(records)) {
  const reconstructedLength = record.text.length;
  for (const [start, end] of record.spans) {
    if (start < 0 || end <= start || end > reconstructedLength) {
      throw new Error(`Invalid red-letter span ${start}:${end} for ${key}`);
    }
  }
}

const output = {
  meta: {
    translationId,
    revision,
    authority: 'publisher-usfm',
    sourceUrl: SOURCE_URLS[translationId] || null,
    license: translationId.startsWith('web') ? 'Public Domain' : null,
    marker: '\\wj',
    generatedAt: new Date().toISOString().slice(0, 10),
    verseCount: Object.keys(records).length,
  },
  verses: records,
};

fs.writeFileSync(path.resolve(outputPath), JSON.stringify(output));
console.log(`Wrote ${output.meta.verseCount} marked verses to ${path.resolve(outputPath)}`);
