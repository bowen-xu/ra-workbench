// Original Tauri 2.11.5 src/path/plugin.rs join/normalize_path_no_absolute,
// revision 7cd71369c00978a3783b6ae3e9972358abbe4ae6 (published crate).
// Copyright 2019-2024 Tauri Programme within The Commons Conservancy.
// SPDX-License-Identifier: Apache-2.0 OR MIT
import path from 'node:path';

/** Keep original lexical joining, including excess parents being popped at an
 * empty relative path and removal of trailing separators. No filesystem I/O. */
export function joinPlatformPaths(parts: readonly string[]): string {
  const raw = parts.map(part => part && !/[\\/]$/u.test(part) ? part + path.sep : part).join('');
  const root = path.parse(raw).root, names: string[] = [];
  for (const part of raw.slice(root.length).split(process.platform === 'win32' ? /[\\/]/u : '/')) {
    if (!part || part === '.') continue;
    if (part === '..') names.pop(); else names.push(part);
  }
  let result = root;
  for (const name of names) {if (result && !/[\\/]$/u.test(result)) result += path.sep; result += name;}
  return result || '.';
}
