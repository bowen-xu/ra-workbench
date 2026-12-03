// Native process roles are Core concepts. The selected package supplies its
// identity and capabilities through its manifest; Core does not select a
// protocol by plugin id.
export type NativeProfile = 'preview' | 'project' | 'source';
export const NativeProfile = {
  Preview: 'preview',
  ProjectFiles: 'project',
  SourceTrace: 'source',
  pluginId(profile: NativeProfile): string {return `native.${profile}`;},
  capability(profile: NativeProfile): string {return `native.${profile}`;},
  protocolVersion(profile: NativeProfile): number {return profile === 'preview' ? 1 : 2;},
  executableName(profile: NativeProfile): string {return `native-${profile}.host`;},
  maxFrameBytes(_profile: NativeProfile): number {return 64 * 1024 * 1024;},
} as const;
