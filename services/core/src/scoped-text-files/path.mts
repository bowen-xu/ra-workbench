// Source-relative path validation using the shared workspace recovery-file rules.
import {isRecoveryFileName} from '@research-assistant/agent-api/workspace';
import {TextFileError} from '../scoped-text-files.mts';

export function validateRelativePath(relative: string): string {
  if (relative === '' || /[\ud800-\udfff]/u.test(relative) || Buffer.byteLength(relative) > 1024
    || relative.includes('\0') || relative.includes('\\') || relative.startsWith('/')
    || relative.endsWith('/') || relative === '.' || relative.startsWith('./')) {
    throw new TextFileError('InvalidPath');
  }
  for (const segment of relative.split('/')) {
    if (segment === '' || segment === '.') continue;
    const stem = (segment.split('.')[0] ?? segment).replace(/[A-Z]/gu, ch => ch.toLowerCase());
    if (segment === '..' || segment.endsWith(' ') || segment.endsWith('.') || isRecoveryFileName(segment)
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?![\s\S])/u.test(stem)) {
      throw new TextFileError('InvalidPath');
    }
  }
  return relative;
}
