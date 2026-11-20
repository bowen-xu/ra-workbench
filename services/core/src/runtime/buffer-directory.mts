import {opendir} from 'node:fs/promises';
import type {Dirent, OpenDirOptions, PathLike} from 'node:fs';

// Node's byte-name mode preserves POSIX filenames, including invalid UTF-8.
// The installed @types/node models only text-name opendir; retain the actual
// streaming API rather than materializing an unbounded readdir result.
declare module 'node:fs/promises' {
  function opendir(path: PathLike, options: Omit<OpenDirOptions, 'encoding'> & {encoding: 'buffer'}): Promise<AsyncIterable<Dirent<Buffer>>>;
}

export async function* bufferDirectory(directory: string): AsyncGenerator<Dirent<Buffer>> {
  yield* await opendir(directory, {encoding: 'buffer'});
}
