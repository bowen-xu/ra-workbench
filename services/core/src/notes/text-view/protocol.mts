import { readFile } from 'node:fs/promises';
export interface Tag { attributes: string[] }
export interface Protocol { version: number; tags: Record<string, Tag>; colors: string[]; alignments: string[] }
const raw: unknown = JSON.parse(await readFile(new URL('./protocol.json', import.meta.url), 'utf8'));
if (!raw || typeof raw !== 'object' || !('version' in raw) || typeof raw.version !== 'number' || !('tags' in raw)
  || !('colors' in raw) || !Array.isArray(raw.colors) || !('alignments' in raw) || !Array.isArray(raw.alignments)) throw new Error('compiled note text protocol must be valid');
export const DEFINITION = raw as Protocol;
