import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export const SUGGESTION_SCHEMA = "strip-and-spelling-v1";
type SpellingRow = Record<string, unknown>;
type RankedWord = readonly [word: string, rank: number];
export function stripWord(word: string): string { return word.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase(); }
export function spellingRank(row: SpellingRow, word: string): number | undefined {
  if (!/^[a-z]{3,32}$/.test(word)) return undefined;
  const frequency = Math.min(...[Number(row.frq), Number(row.bnc)].filter(value => value > 0));
  const stars = Number(row.collins);
  if (frequency > 50_000 && stars <= 0 && Number(row.oxford) !== 1) return undefined;
  return Number.isFinite(frequency) ? frequency : 50_001 + Math.max(0, 5 - stars);
}
export async function writeSpellingIndex(words: ReadonlyMap<string, number>, directory: string): Promise<{schema: string; spellingWordCount: number; files: Record<string, {bytes: number; sha256: string}>}> {
  const groups = new Map<number, RankedWord[]>();
  for (const [word, rank] of words) {
    const rows = groups.get(word.length) ?? []; rows.push([word, rank]); groups.set(word.length, rows);
  }
  const files: Record<string, {bytes: number; sha256: string}> = {};
  for (const [length, rows] of [...groups].sort(([a], [b]) => a - b)) {
    rows.sort((a: RankedWord, b: RankedWord) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const name = `spelling-${String(length).padStart(2, "0")}.json`, json = JSON.stringify(rows);
    files[name] = { bytes: Buffer.byteLength(json), sha256: createHash("sha256").update(json).digest("hex") };
    await writeFile(resolve(directory, name), json);
  }
  return { schema: SUGGESTION_SCHEMA, spellingWordCount: words.size, files };
}
