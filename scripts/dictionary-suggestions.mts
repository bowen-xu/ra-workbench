import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";

export const SUGGESTION_SCHEMA = "strip-and-spelling-v1";
export const SUGGESTION_RANKING_POLICY = "freq-collins-oxford-exam-tag-v1";
const EXAM_SYLLABUS_TAG_OFFSETS: ReadonlyMap<string, number> = new Map([
  ["zk", 0],
  ["gk", 1],
  ["cet4", 2],
  ["cet6", 3],
  ["ky", 4],
  ["ielts", 5],
  ["toefl", 6],
  ["gre", 7],
]);
type SpellingRow = Record<string, unknown>;
type RankedWord = readonly [word: string, rank: number];
export function stripWord(word: string): string { return word.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase(); }
function examSyllabusTagRankOffset(rawTag: unknown): number | undefined {
  if (typeof rawTag !== "string") return undefined;
  const trimmed = rawTag.trim();
  if (!trimmed) return undefined;
  let best: number | undefined;
  for (const token of trimmed.split(/\s+/u)) {
    const offset = EXAM_SYLLABUS_TAG_OFFSETS.get(token.toLowerCase());
    if (offset !== undefined && (best === undefined || offset < best)) best = offset;
  }
  return best;
}
export function spellingRank(row: SpellingRow, word: string): number | undefined {
  if (!/^[a-z]{3,32}$/.test(word)) return undefined;
  const frequency = Math.min(...[Number(row.frq), Number(row.bnc)].filter(value => Number.isFinite(value) && value > 0));
  const rawStars = Number(row.collins);
  const stars = Number.isFinite(rawStars) && rawStars > 0 ? Math.min(5, rawStars) : 0;
  const isOxford = Number(row.oxford) === 1;
  const examTagOffset = examSyllabusTagRankOffset(row.tag);
  if (frequency > 50_000 && stars <= 0 && !isOxford && examTagOffset === undefined) return undefined;
  if (Number.isFinite(frequency)) return frequency;
  if (stars > 0 || isOxford) return 50_001 + Math.max(0, 5 - stars);
  return 50_007 + examTagOffset!;
}
export async function writeSpellingIndex(words: ReadonlyMap<string, number>, directory: string): Promise<{schema: string; rankingPolicy: string; spellingWordCount: number; files: Record<string, {bytes: number; sha256: string}>}> {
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
  return { schema: SUGGESTION_SCHEMA, rankingPolicy: SUGGESTION_RANKING_POLICY, spellingWordCount: words.size, files };
}
