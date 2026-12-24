import assert from 'node:assert/strict';
import test from 'node:test';
import {
  decodeRankedBucket,
  decodeSpellLexicon,
  encodeSpellLexicon,
  hasExpandedWord,
  isAsciiWord,
  isSpellCheckableWord,
  parseDefinitionBlockJson,
  SPELL_LEXICON_FORMAT_VERSION,
  SPELL_LEXICON_HEADER_BYTES,
  type RankedWordEntry,
} from './dictionary-v3-format.mts';

test('encodes and decodes empty base, expanded, and ranked sections', () => {
  const encoded = encodeSpellLexicon({
    baseWords: [],
    expandedWords: [],
    rankedCoreWords: new Map(),
    blockSize: 64,
  });
  assert.equal(encoded.byteLength, SPELL_LEXICON_HEADER_BYTES);

  const decoded = decodeSpellLexicon(encoded);
  assert.equal(decoded.formatVersion, SPELL_LEXICON_FORMAT_VERSION);
  assert.equal(decoded.blockSize, 64);
  assert.equal(decoded.baseWords.size, 0);
  assert.equal(decoded.expandedWordCount, 0);
  assert.equal(decoded.expandedBlockCount, 0);
  assert.equal(decoded.rankedBuckets.size, 0);
  assert.equal(decoded.hasBaseWord('are'), false);
  assert.equal(decoded.hasExpandedWord('asdf'), false);
  assert.equal(decoded.classifyWord('are'), 'unknown');
  assert.deepEqual(decoded.decodeRankedBucket(5), []);
});

test('Front-Coding lookup handles first word, last word, middle words, single-byte diffs, and multi-block boundaries', () => {
  const expanded = [
    'aa', 'ab', 'aba', 'abb', 'abc', 'abd', 'abdfa', 'abdfb',
    'agglomerate', 'agglomerated', 'agglomerates', 'agglomerating',
    'asdf', 'asdg', 'asde',
    "don't", "do's", 'e-mail', 'e-mails',
    'zebra', 'zebras', 'zz', 'zzz',
  ];
  const base = ['are', 'running', "won't", 'algorithm', 'algorithms'];

  for (const blockSize of [1, 2, 3, 4, 8, 32, 64]) {
    const encoded = encodeSpellLexicon({
      baseWords: base,
      expandedWords: expanded,
      rankedCoreWords: new Map(),
      blockSize,
    });
    const decoded = decodeSpellLexicon(encoded);
    assert.equal(decoded.expandedWordCount, expanded.length);
    assert.equal(decoded.expandedBlockCount, Math.ceil(expanded.length / blockSize));

    for (const word of base) {
      assert.equal(decoded.classifyWord(word), 'base', `blockSize=${blockSize} base=${word}`);
    }
    for (const word of expanded) {
      assert.equal(hasExpandedWord(decoded, word), true, `blockSize=${blockSize} expanded=${word}`);
      assert.equal(decoded.classifyWord(word), 'expanded', `blockSize=${blockSize} classify=${word}`);
    }

    const absent = [
      '', 'a', 'a0', 'aaa', 'ab0', 'abdf', 'abdfc', 'abdfe',
      'agglomerat', 'agglomeratez', 'asda', 'asdh', 'z', 'zebr', 'zzzz',
      '!', '~',
    ];
    for (const word of absent) {
      assert.equal(hasExpandedWord(decoded, word), false, `blockSize=${blockSize} absent=${word}`);
      assert.equal(decoded.classifyWord(word), 'unknown', `blockSize=${blockSize} absent=${word}`);
    }
  }
});

test('handles long words up to 255 bytes and rejects > 255 bytes', () => {
  const longWord48 = 'a'.repeat(48);
  const longWord200 = 'b'.repeat(199) + 'c';
  const longWord200Neighbor = 'b'.repeat(199) + 'd';
  const longWord255 = 'z'.repeat(255);

  const encoded = encodeSpellLexicon({
    baseWords: [longWord48],
    expandedWords: [longWord200, longWord200Neighbor, longWord255],
    rankedCoreWords: new Map(),
    blockSize: 2,
  });
  const decoded = decodeSpellLexicon(encoded);

  assert.equal(decoded.hasBaseWord(longWord48), true);
  assert.equal(decoded.hasExpandedWord(longWord200), true);
  assert.equal(decoded.hasExpandedWord(longWord200Neighbor), true);
  assert.equal(decoded.hasExpandedWord(longWord255), true);
  assert.equal(decoded.hasExpandedWord('b'.repeat(199) + 'e'), false);
  assert.equal(decoded.hasExpandedWord('z'.repeat(256)), false);

  assert.throws(
    () => encodeSpellLexicon({ baseWords: [], expandedWords: ['x'.repeat(256)], rankedCoreWords: new Map() }),
    /DICTIONARY_V3_NON_ASCII_WORD/,
  );
});

test('rejects non-ASCII words on encode and returns false on non-ASCII lookup', () => {
  assert.equal(isAsciiWord('hello'), true);
  assert.equal(isAsciiWord('café'), false);
  assert.equal(isAsciiWord('中文'), false);
  assert.equal(isAsciiWord('a\nb'), false);
  assert.equal(isAsciiWord(''), false);

  assert.equal(isSpellCheckableWord("won't"), true);
  assert.equal(isSpellCheckableWord('state-of-the-art'), true);
  assert.equal(isSpellCheckableWord('a'), false);
  assert.equal(isSpellCheckableWord('a'.repeat(49)), false);
  assert.equal(isSpellCheckableWord('foo bar'), false);
  assert.equal(isSpellCheckableWord('foo2bar'), false);

  assert.throws(
    () => encodeSpellLexicon({ baseWords: ['café'], expandedWords: [], rankedCoreWords: new Map() }),
    /DICTIONARY_V3_NON_ASCII_WORD/,
  );
  assert.throws(
    () => encodeSpellLexicon({ baseWords: [], expandedWords: ['naïve'], rankedCoreWords: new Map() }),
    /DICTIONARY_V3_NON_ASCII_WORD/,
  );

  const decoded = decodeSpellLexicon(encodeSpellLexicon({
    baseWords: ['cafe'],
    expandedWords: ['naive'],
    rankedCoreWords: new Map(),
  }));
  assert.equal(decoded.hasExpandedWord('naïve'), false);
  assert.equal(decoded.hasExpandedWord('中文'), false);
  assert.equal(decoded.classifyWord('café'), 'unknown');
});

test('rejects corrupt magic, wrong version, truncated header/sections, and trailing bytes', () => {
  const valid = encodeSpellLexicon({
    baseWords: ['alpha', 'alpine', 'beta'],
    expandedWords: ['gamma', 'gammaglobulin', 'delta', 'epsilon'],
    rankedCoreWords: new Map<number, readonly RankedWordEntry[]>([
      [5, [['alpha', 120], ['gamma', 50001], ['delta', 123456]]],
    ]),
    blockSize: 2,
  });

  // Corrupt magic
  const badMagic = valid.slice();
  badMagic[0] = 0x58;
  assert.throws(() => decodeSpellLexicon(badMagic), /DICTIONARY_V3_INVALID_MAGIC/);

  // Wrong version
  const badVersion = valid.slice();
  new DataView(badVersion.buffer).setUint32(8, 2, true);
  assert.throws(() => decodeSpellLexicon(badVersion), /DICTIONARY_V3_UNSUPPORTED_VERSION/);

  // Truncated header
  assert.throws(() => decodeSpellLexicon(valid.subarray(0, 12)), /DICTIONARY_V3_TRUNCATED_HEADER/);

  // Truncated body at multiple cut points
  for (const cut of [SPELL_LEXICON_HEADER_BYTES + 1, valid.byteLength - 1, valid.byteLength - 5]) {
    assert.throws(() => decodeSpellLexicon(valid.subarray(0, cut)), /DICTIONARY_V3_/);
  }

  // Trailing garbage byte
  const withTrailing = new Uint8Array(valid.byteLength + 1);
  withTrailing.set(valid);
  withTrailing[valid.byteLength] = 0x00;
  assert.throws(() => decodeSpellLexicon(withTrailing), /DICTIONARY_V3_TRAILING_FILE_BYTES/);
});

test('encodes and lazily decodes rankedCoreWords buckets with large varint ranks', () => {
  const ranked = new Map<number, readonly RankedWordEntry[]>([
    [3, [['the', 1], ['and', 2], ['cat', 450], ['are', 15]]],
    [9, [['algorithm', 3200], ['aberrantx', 50014], ['zygomorph', 1234567]]],
  ]);
  const encoded = encodeSpellLexicon({
    baseWords: ['the', 'and', 'are'],
    expandedWords: ['zygomorph'],
    rankedCoreWords: ranked,
  });
  const decoded = decodeSpellLexicon(encoded);

  assert.equal(decoded.rankedBuckets.size, 2);
  assert.deepEqual(decodeRankedBucket(decoded, 4), []);

  const len3 = decoded.decodeRankedBucket(3);
  assert.deepEqual(len3, [
    ['and', 2],
    ['are', 15],
    ['cat', 450],
    ['the', 1],
  ]);

  const len9 = decoded.decodeRankedBucket(9);
  assert.deepEqual(len9, [
    ['aberrantx', 50014],
    ['algorithm', 3200],
    ['zygomorph', 1234567],
  ]);
});

test('parseDefinitionBlockJson validates valid and invalid slot tuples', () => {
  const validJson = JSON.stringify([
    ['algorithm', [['algorithm', 'ælgərɪðəm', 'n. 算法', 'a step-by-step procedure', 's:algorithms']], [], ['algorithms']],
    ['algorithms', [], ['algorithm'], []],
  ]);
  const slots = parseDefinitionBlockJson(validJson);
  assert.equal(slots.length, 2);
  assert.equal(slots[0]![0], 'algorithm');
  assert.equal(slots[0]![1][0]![0], 'algorithm');
  assert.deepEqual(slots[1]![2], ['algorithm']);

  assert.throws(() => parseDefinitionBlockJson('{}'), /DICTIONARY_V3_BLOCK_NOT_ARRAY/);
  assert.throws(() => parseDefinitionBlockJson('[[[], []]]'), /DICTIONARY_V3_SLOT_TUPLE_INVALID/);
  assert.throws(() => parseDefinitionBlockJson('[["algorithm", [["a","b"]], [], []]]'), /DICTIONARY_V3_SLOT_ENTRY_INVALID/);
});
