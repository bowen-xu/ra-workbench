// Native process roles are Core concepts. The selected package supplies its
// identity and capabilities through its manifest; Core does not select a
// protocol by plugin id. Each role's capability is the SDK protocol's own, so a
// package that predates the role declaration is still selected by what it provides.
import * as sdk from '@research-assistant/workbench-backend-sdk';
export type NativeProfile = 'preview' | 'project';
export const NativeProfile = {
  Preview: 'preview',
  ProjectFiles: 'project',
  pluginId(profile: NativeProfile): string {return `native.${profile}`;},
  capability(profile: NativeProfile): string {
    return profile === 'preview' ? sdk.protocol.CAPABILITY_ID : sdk.project_files_protocol.CAPABILITY_ID;
  },
  protocolVersion(profile: NativeProfile): number {return profile === 'preview' ? 1 : 2;},
  // No file extension: bundled Node ESM hosts launched via `#!/usr/bin/env node` fail with ERR_UNKNOWN_FILE_EXTENSION on unknown extensions.
  executableName(profile: NativeProfile): string {return `native-${profile}-host`;},
  maxFrameBytes(_profile: NativeProfile): number {return 64 * 1024 * 1024;},
} as const;
