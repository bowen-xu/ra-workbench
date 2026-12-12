// Original Codex-derived injection adapter, e363b08c, Copyright 2025 OpenAI, Apache-2.0.
import { realpath } from 'node:fs/promises';
import { selectInputs } from '@research-assistant/agent-core/skills/selection';
import type { SubmissionSkill, SkillIdentity } from '@research-assistant/agent-core/skills';
import type { SkillInstructions } from '@research-assistant/agent-core/skills/instructions';
import { SubmissionError, type ContextText } from '@research-assistant/agent-core/submission';
import { validate as validateUserInput, type UserInput } from '@research-assistant/agent-core/user-input';
import type { AppStore } from '../../storage/index.mts';
import type { Connection } from '../../storage/connection.mts';
import { InstructionReadError, type InstructionAuthorization } from '../instructions.mts';
import { readFromRoot } from '../mcp-config.mts';
import { read as readApproval } from '../repository/mcp-approvals.mts';
import { loadSelected } from './files.mts';
import { relative } from './packages.mts';
import { freeze } from './application.mts';

export async function loadPrompts(root: string, skills: readonly SubmissionSkill[], authorize: InstructionAuthorization) {
  let remaining = 1048576n;
  const prompts: SkillInstructions[] = [];
  for (const skill of skills.filter(skill => skill.explicit)) {
    let loaded;
    try {
      loaded = await loadSelected(root, skill.descriptor, true, remaining, authorize);
    } catch {
      throw new InstructionReadError('InvalidScope');
    }
    const contents = frozenContents(loaded.body, loaded.identity);
    const bytes = BigInt(Buffer.byteLength(contents));
    if (bytes > remaining)
      throw new InstructionReadError('Budget');
    remaining -= bytes;
    prompts.push({
      identity: loaded.identity,
      name: skill.descriptor.name,
      contents,
    });
  }
  return prompts;
}

export function frozenContents(body: string, identity: SkillIdentity) {
  return `${body}\n\nRead-only skill package, when shell is authorized: ${relative(identity)}. Run scripts only through the registered shell tools. Report missing dependencies; do not install them implicitly.`;
}

export async function freezeApplication(root: string, text: string, input: readonly UserInput[]) {
  try {
    validateUserInput(input, text);
  } catch {
    throw new InstructionReadError('InvalidScope');
  }
  const catalog = await freeze(root, text);
  const items = input.filter(item => item.type === 'skill' && item.identity.environment_id === 'application');
  let skills: SubmissionSkill[];
  try {
    skills = selectInputs(catalog.map(skill => skill.descriptor), text, items);
  } catch {
    throw new InstructionReadError('InvalidScope');
  }
  if (skills.some(skill => skill.explicit)) {
    let canonical: string;
    try {
      canonical = await realpath(root);
    } catch {
      throw new InstructionReadError('Unavailable');
    }
    const prompts = await loadPrompts(canonical, skills, identity => {
      if (identity.canonicalPath !== canonical) {
        throw new InstructionReadError('Unauthorized');
      }
    });
    return [skills, prompts] as const;
  }
  return [skills, []] as const;
}

export async function validateMentions(store: AppStore, db: Connection, input: readonly UserInput[], _context: readonly ContextText[]) {
  for (const item of input) {
    if (item.type !== 'mention' || item.target.kind === 'file')
      continue;
    const target = item.target;
    let servers;
    try {
      servers = await readFromRoot(store.agentConfigurationDirectory()) ?? [];
    } catch {
      throw new SubmissionError('Unavailable');
    }
    const server = servers.find(server => server.serverId === target.serverId && server.environmentId === target.environmentId && server.revision === target.revision && server.enabled);
    if (!server)
      continue;
    let approved;
    try {
      approved = await readApproval(db, target.serverId);
    } catch {
      throw new SubmissionError('Unavailable');
    }
    if (!approved || approved.environment_id !== server.environmentId || approved.revision !== server.revision) {
      continue;
    }
  }
}
