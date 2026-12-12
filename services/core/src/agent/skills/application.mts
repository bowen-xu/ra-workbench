// Original application-scoped skill catalog; non-workspace hosts freeze only this trusted configuration root.
import { stat, realpath } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';
import { selectExplicit, selectExplicitSources } from '@research-assistant/agent-core/skills/selection';
import { SubmissionError, type SubmissionInput, type SubmissionRecord } from '@research-assistant/agent-core/submission';
import { OwnedToolRegistration } from '@research-assistant/agent-core/tool-registry';
import { InstructionReadError } from '../instructions.mts';
import { read as skillRules } from '../config/skills.mts';
import { ComposedToolExecutor } from '../composed-tools.mts';
import type { AppStore } from '../../storage/index.mts';
import { discoverUnder, type SkillDiscovery } from './discovery.mts';
import { readDescriptor, SkillReadError } from './files.mts';
import { SkillTools, type RegisteredSkill } from './tools.mts';

const ENVIRONMENT = 'application', SKILL_ROOT = '.agents/skills';

function within(path: string) {
  const below = relative(SKILL_ROOT, path);
  return below === '' || below !== '..' && !below.startsWith('..' + sep) && !isAbsolute(below);
}

export async function discover(configurationDirectory: string): Promise<SkillDiscovery> {
  try {
    await stat(configurationDirectory);
  } catch {
    return { skills: [], rejected: [] };
  }
  let root: string;
  try {
    root = await realpath(configurationDirectory);
  } catch {
    throw new InstructionReadError('Unavailable');
  }
  let result: SkillDiscovery;
  try {
    result = await discoverUnder(root, SKILL_ROOT, ENVIRONMENT, 8, identity => {
      if (identity.canonicalPath !== root)
        throw new InstructionReadError('Unauthorized');
    });
  } catch (cause) {
    if (cause instanceof SkillReadError && cause.kind === 'Read' && cause.original instanceof InstructionReadError) {
      throw cause.original;
    }
    throw new InstructionReadError('InvalidScope');
  }
  for (let index = 0; index < result.skills.length; index++) {
    try {
      result.skills[index] = await readDescriptor(root, result.skills[index]!.identity.source_id, ENVIRONMENT, () => { });
    } catch {
      throw new InstructionReadError('InvalidScope');
    }
  }
  return result;
}

export function validate(input: SubmissionInput) {
  for (const skill of input.skills) {
    if (skill.descriptor.identity.environment_id !== ENVIRONMENT || !within(skill.descriptor.identity.source_id)) {
      throw new SubmissionError('Corrupt');
    }
  }
}

export async function freeze(configurationDirectory: string, userText: string) {
  const catalog = await discover(configurationDirectory);
  if (catalog.rejected.length)
    throw new InstructionReadError('InvalidScope');
  let rules;
  try {
    rules = await skillRules(configurationDirectory);
  } catch (cause) {
    if ((cause as {
      kind?: string;
    })?.kind === 'Read') {
      throw (cause as {
        original: unknown;
      }).original;
    }
    throw new InstructionReadError('InvalidScope');
  }
  try {
    return selectExplicit(catalog.skills.filter(skill => rules.enabled(skill.identity.source_id)), userText);
  } catch {
    throw new InstructionReadError('InvalidScope');
  }
}

export async function freezeSources(configurationDirectory: string, sourceIds: readonly string[]) {
  const catalog = await discover(configurationDirectory);
  if (catalog.rejected.length)
    throw new InstructionReadError('InvalidScope');
  let rules;
  try {
    rules = await skillRules(configurationDirectory);
  } catch (cause) {
    if ((cause as {
      kind?: string;
    })?.kind === 'Read') {
      throw (cause as {
        original: unknown;
      }).original;
    }
    throw new InstructionReadError('InvalidScope');
  }
  try {
    return selectExplicitSources(catalog.skills.filter(skill => rules.enabled(skill.identity.source_id)), sourceIds);
  } catch {
    throw new InstructionReadError('InvalidScope');
  }
}

export async function tools(store: AppStore, record: SubmissionRecord) {
  if (record.input.skills.length === 0) {
    try {
      return new SkillTools([], 1024n * 1024n);
    } catch {
      throw new SubmissionError('Corrupt');
    }
  }
  let root: string;
  try {
    root = await realpath(store.agentConfigurationDirectory());
  } catch {
    throw new SubmissionError('Unavailable');
  }
  const registrations: RegisteredSkill[] = [];
  for (const skill of record.input.skills) {
    if (skill.descriptor.identity.environment_id !== ENVIRONMENT || !within(skill.descriptor.identity.source_id)) {
      throw new SubmissionError('Corrupt');
    }
    registrations.push({
      descriptor: structuredClone(skill.descriptor),
      root,
      explicit: skill.explicit,
      authorize: identity => {
        if (identity.canonicalPath !== root)
          throw new InstructionReadError('Unauthorized');
      },
    });
  }
  try {
    return new SkillTools(registrations, 1024n * 1024n).withTurnSelections(store, record.turn_id);
  } catch {
    throw new SubmissionError('Corrupt');
  }
}

export async function registration(store: AppStore, record: SubmissionRecord, previous: OwnedToolRegistration) {
  const skills = await tools(store, record);
  const own = skills.definitions();
  const [original, executor] = previous.intoParts();
  const definitions = original.filter(definition => !own.some(skill => skill.name === definition.name && skill.namespace === definition.namespace));
  const fallback = [...definitions];
  return new OwnedToolRegistration([...definitions, ...own], new ComposedToolExecutor(skills, own, executor, fallback));
}
