// Original core/runtime_plugins/native/profile.rs, Workbench c54f796.
import * as writing from '@research-assistant/workbench-backend-sdk/protocol';
import * as literature from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import * as projects from '@research-assistant/workbench-backend-sdk/writing-projects-protocol';
export type NativeProfile = 'writingPreview' | 'writingProjects' | 'noteTraceDecision';
function protocol(profile: NativeProfile) {return profile === 'writingPreview' ? writing : profile === 'writingProjects' ? projects : literature;}
export const NativeProfile = {
  WritingPreview: 'writingPreview', WritingProjects: 'writingProjects', NoteTraceDecision: 'noteTraceDecision',
  pluginId(profile: NativeProfile): string {return protocol(profile).PLUGIN_ID;},
  capability(profile: NativeProfile): string {return protocol(profile).CAPABILITY_ID;},
  protocolVersion(profile: NativeProfile): number {return protocol(profile).PROTOCOL_VERSION;},
  executableName(profile: NativeProfile): string {return profile === 'noteTraceDecision' ? 'literature-library-host' : 'writing-projects-host';},
  maxFrameBytes(profile: NativeProfile): number {return protocol(profile).MAX_FRAME_BYTES;},
} as const;
