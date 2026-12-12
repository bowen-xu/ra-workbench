// Original frozen skill identities are checked against current native workspace resource trust, without expanding sources.
import { realpath } from 'node:fs/promises';
import { join, sep, isAbsolute } from 'node:path';
import { normalizeUuid as parseUuid } from '@research-assistant/agent-core/conversation';
import { SubmissionError, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import type { AppStore } from '../../storage/index.mts';
import { InstructionReadError } from '../instructions.mts';
import * as instructionTrust from '../repository/instruction-trust.mts';
import { SkillTools, type RegisteredSkill } from '../skills/tools.mts';
import { OwnedTask } from '../../runtime-plugins/native/owned-task.mts';
import { workspaceEnvironmentResourceId } from '../workspace-scope.mts';
import { checkBinding, validateScope, WorkspaceSubmissionError } from '../workspace-submission.mts';

export async function forSubmission(store: AppStore, record: SubmissionRecord) {
  const task = new OwnedTask(async () => {
    try {
      const registrations: RegisteredSkill[] = [];
      for (const skill of record.input.skills) {
        if (skill.descriptor.identity.environment_id === 'application') {
          let root;
          try {
            root = await realpath(store.agentConfigurationDirectory());
          } catch {
            throw new SubmissionError('Unavailable');
          }
          registrations.push({
            descriptor: skill.descriptor,
            root,
            explicit: skill.explicit,
            authorize: async (identity) => {
              if (identity.canonicalPath !== root)
                throw new InstructionReadError('Unauthorized');
            },
          });
          continue;
        }
        let resource;
        try {
          const rawId = workspaceEnvironmentResourceId(skill.descriptor.identity.environment_id);
          if (rawId === null)
            throw new SubmissionError('Corrupt');
          resource = parseUuid(rawId);
        } catch {
          throw new SubmissionError('Corrupt');
        }
        validateScope(record, resource);
        const source = skill.descriptor.identity.source_id;
        const parts = source.split(sep).filter(part => part !== '' && part !== '.');
        if (isAbsolute(source) || parts[0] !== '.agents' || parts[1] !== 'skills') {
          throw new SubmissionError('Corrupt');
        }
        let container;
        try {
          container = await realpath(store.workspaceResourceDirectory());
        } catch {
          throw new WorkspaceSubmissionError('Unavailable');
        }
        const root = join(container, resource, 'source');
        const database = store.sharedAgentConnection();
        registrations.push({
          descriptor: skill.descriptor,
          root,
          explicit: skill.explicit,
          authorize: async (identity) => {
            const scope = await instructionTrust.confirmed(store, resource).catch(() => {
              throw new InstructionReadError('Unavailable');
            });
            let db;
            try {
              db = await database.lock();
            } catch {
              throw new InstructionReadError('Unavailable');
            }
            try {
              try {
                await checkBinding(db.raw, record.conversation_id, resource);
              } catch {
                throw new InstructionReadError('Unauthorized');
              }
              let trusted;
              try {
                trusted = await instructionTrust.isTrusted(db.raw, resource, identity, scope);
              } catch {
                throw new InstructionReadError('Unavailable');
              }
              if (!trusted)
                throw new InstructionReadError('Unauthorized');
            } finally {
              await db.close();
            }
          },
        });
      }
      let tools;
      try {
        tools = new SkillTools(registrations, 1024n * 1024n);
      } catch {
        throw new SubmissionError('Corrupt');
      }
      return { Ok: tools.withTurnSelections(store, record.turn_id) } as const;
    } catch (cause) {
      if (cause instanceof SubmissionError) {
        return { Err: new WorkspaceSubmissionError('Input', cause) } as const;
      }
      if (cause instanceof WorkspaceSubmissionError)
        return { Err: cause } as const;
      throw cause;
    }
  });
  let result;
  try {
    result = await task.take();
  } catch {
    throw new WorkspaceSubmissionError('Unavailable');
  }
  if ('Err' in result)
    throw result.Err;
  return result.Ok;
}
