import path from 'node:path';
import {StorageError} from './error.mts';

export const PRODUCTION_IDENTIFIER = 'com.bowenxu.research-assistant';
export const DEVELOPMENT_IDENTIFIER = 'com.bowenxu.research-assistant.dev';
export const DEVELOPMENT_DATA_DIRECTORY_VARIABLE = 'RESEARCH_ASSISTANT_DEVELOPMENT_DATA_DIRECTORY';

export function developmentDataDirectoryOverride(environment: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = environment[DEVELOPMENT_DATA_DIRECTORY_VARIABLE];
  return value === undefined ? undefined : validateDevelopmentDataDirectory(value);
}

export function validateDevelopmentDataDirectory(directory: string): string {
  const parent = path.dirname(directory);
  if (!path.isAbsolute(directory) || parent === path.parse(directory).root
    || directory.split(path.sep).includes('..')) {
    throw new StorageError('UnsafeDataEnvironment', DEVELOPMENT_DATA_DIRECTORY_VARIABLE + ' 必须是非根目录下、不含 `..` 的绝对路径');
  }
  return directory;
}

export function validateDataEnvironment(actualIdentifier: string, isDebugBuild: boolean, usesDevelopmentData: boolean): void {
  if (isDebugBuild && !usesDevelopmentData) throw new StorageError('UnsafeDataEnvironment', 'debug 构建必须启用 development-data 特性');
  const expected = usesDevelopmentData ? DEVELOPMENT_IDENTIFIER : PRODUCTION_IDENTIFIER;
  if (actualIdentifier !== expected) throw new StorageError('UnsafeDataEnvironment', '当前构建要求 identifier `' + expected + '`，实际为 `' + actualIdentifier + '`');
}
