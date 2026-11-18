// Original core/doi.rs. Preserve the fixed extraction, resolver and trailing-wrapper rules.
import {rustTrim} from '@research-assistant/agent-core/primitives';
let pattern: RegExp | null = null;
function doiPattern(): RegExp {return pattern ??= /10(?:\.[0-9]{4,})?\/[^\p{White_Space}]*[^\p{White_Space}.,]/u;}
function asciiLower(value: string): string {return value.replace(/[A-Z]/gu, character => character.toLowerCase());}
function bytePrefix(value: string, max: number): string | null {const bytes = Buffer.from(value); try {return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes.subarray(0, Math.min(bytes.length, max)));} catch {return null;}}
function isUrlLike(value: string): boolean {return asciiLower(bytePrefix(value, 8) ?? '').startsWith('http:') || asciiLower(bytePrefix(value, 9) ?? '').startsWith('https:');}
function decodeDoiInput(value: string): string {
  if (isUrlLike(value)) {const bytes = Buffer.from(value), output: number[] = []; for (let index = 0; index < bytes.length; index++) {const byte = bytes[index]!; if (byte === 37 && index + 2 < bytes.length) {const first = hex(bytes[index + 1]!), second = hex(bytes[index + 2]!); if (first !== null && second !== null) {output.push(first * 16 + second); index += 2; continue;}} output.push(byte);} try {return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(Uint8Array.from(output));} catch {return value;}}
  const opening = Math.min(...['%3C', '%3c'].map(marker => {const index = value.indexOf(marker); return index < 0 ? Infinity : index;})), closing = Math.min(...['%3E', '%3e'].map(marker => {const index = value.indexOf(marker); return index < 0 ? Infinity : index;}));
  return Number.isFinite(opening) && Number.isFinite(closing) && opening < closing ? value.replaceAll('%3C', '<').replaceAll('%3c', '<').replaceAll('%3E', '>').replaceAll('%3e', '>') : value;
}
function hex(byte: number): number | null {return byte >= 48 && byte <= 57 ? byte - 48 : byte >= 65 && byte <= 70 ? byte - 55 : byte >= 97 && byte <= 102 ? byte - 87 : null;}
function stripPrefixIgnoreAsciiCase(value: string, prefix: string): string | null {return asciiLower(value.slice(0, prefix.length)) === asciiLower(prefix) ? value.slice(prefix.length) : null;}
function dedicatedDoiCandidate(value: string): string | null {let candidate = rustTrim(value); for (const prefix of ['https://dx.doi.org/', 'http://dx.doi.org/', 'https://doi.org/', 'http://doi.org/', 'dx.doi.org/', 'doi.org/', 'info:doi/', 'info:doi:', 'doi:']) {const stripped = stripPrefixIgnoreAsciiCase(candidate, prefix); if (stripped !== null) {candidate = rustTrim(stripped); break;}} let opening = 0; while (opening < candidate.length && ['(', '[', '{', '<'].includes(candidate[opening]!)) opening++; return candidate.slice(opening).startsWith('10') ? candidate : null;}
function removeDedicatedFieldWhitespace(value: string): string {const candidate = dedicatedDoiCandidate(value); return candidate !== null && /\p{White_Space}/u.test(candidate) ? candidate.replace(/\p{White_Space}/gu, '') : value;}
export function cleanDoi(value: string): string | null {
  const decoded = decodeDoiInput(rustTrim(value)), prepared = removeDedicatedFieldWhitespace(decoded), matched = doiPattern().exec(prepared); if (matched === null) return null; let result = matched[0]; const trailing = result.at(-1), opening = trailing === ']' ? '[' : trailing === ')' ? '(' : trailing === '}' ? '{' : null;
  if (opening !== null) {const before = prepared.slice(0, matched.index), lastOpening = before.lastIndexOf(opening), lastClosing = before.lastIndexOf(trailing!); if (lastOpening >= 0 && (lastClosing < 0 || lastOpening > lastClosing)) result = result.slice(0, -1);} return result;
}
export function normalizedDoi(value: string): string {return (cleanDoi(value) ?? rustTrim(value)).toLowerCase();}
