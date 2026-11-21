import {gunzipSync} from 'node:zlib';

export interface TarEntry {path(): Promise<string>; readAll(): Promise<Uint8Array>;}
function text(bytes: Uint8Array): string {return new TextDecoder('utf-8', {fatal: false}).decode(bytes).replace(/\0.*$/su, '');}
function octal(bytes: Uint8Array): number {const value = text(bytes).trim(); return value === '' ? 0 : Number.parseInt(value, 8);}
export async function* openGzipTar(bytes: Uint8Array): AsyncGenerator<TarEntry> {
  const data = gunzipSync(bytes), entries: TarEntry[] = [];
  for (let offset = 0; offset + 512 <= data.length;) {
    const header = data.subarray(offset, offset + 512); if (header.every(value => value === 0)) break;
    const size = octal(header.subarray(124, 136)), name = text(header.subarray(0, 100)), type = header[156] ?? 0;
    offset += 512; const content = data.slice(offset, offset + size); offset += Math.ceil(size / 512) * 512;
    if (type === 0 || type === 48) {const owned = content.slice(); entries.push({async path() {return name;}, async readAll() {return owned.slice();}});}
  }
  yield* entries;
}
