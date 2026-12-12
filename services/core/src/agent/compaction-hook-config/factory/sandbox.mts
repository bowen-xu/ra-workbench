// Original factory/sandbox.rs, c54f796. Same offline Seatbelt plan and process owner; transcript cannot reveal ungranted/protected paths.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { prepareOfflineSandbox, type OfflineSandboxPaths } from '../../process.mts';
import type { AgentHost } from '../../model.mts';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { compaction_hooks } from '@research-assistant/agent-core/context';
import { HookConfigError, type ConfiguredHook } from '../../compaction-hook-config.mts';
import type { InstructionRootIdentity } from '../../instructions.mts';
import type { ConfigurationAuthority } from '../factory.mts';

export type HookSandboxPaths = (root: InstructionRootIdentity, handler: ConfiguredHook, host: AgentHost, record: SubmissionRecord) => OfflineSandboxPaths | Promise<OfflineSandboxPaths>;

export class OfflineAuthority implements ConfigurationAuthority {
  constructor(readonly inner: ConfigurationAuthority, readonly paths: HookSandboxPaths) { }
  authorizeSource(root: InstructionRootIdentity, host: AgentHost, record: SubmissionRecord) {
    return this.inner.authorizeSource(root, host, record);
  }
  async authorizeCommand(root: InstructionRootIdentity, handler: ConfiguredHook, revision: string, host: AgentHost, record: SubmissionRecord) {
    const plan = await this.inner.authorizeCommand(root, handler, revision, host, record);
    const paths = await this.paths(root, handler, host, record);
    if (plan.transcript_path !== null) {
      const transcript = plan.transcript_path;
      const inside = (root: string) => {
        const relative = path.relative(root, transcript);
        return relative === '' || relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
      };
      let canonical;
      try {
        canonical = await realpath(transcript);
      } catch {
        throw new HookConfigError();
      }
      if (canonical !== transcript || !(inside(paths.work) || paths.readOnly.some(inside)) || paths.protected.some(inside)) {
        throw new HookConfigError();
      }
    }
    let process;
    try {
      process = await prepareOfflineSandbox(plan.process, paths);
    } catch {
      throw new HookConfigError();
    }
    return { ...plan, process };
  }
  check(id: string, revision: string, request: compaction_hooks.CompactionHookRequest) {
    return this.inner.check(id, revision, request);
  }
}
