/** System documents (prompts and bundled skills) a package declares in `manifest.agent.systemDocuments`. */
export interface PluginSystemDocument {
  readonly id: string;
  readonly assetPath: string;
  readonly name: string;
  readonly workflow: string;
  readonly skillPath: string | null;
  readonly embedded: string;
  readonly validateSkillName?: boolean;
  readonly requiredTemplateVars?: readonly string[];
}

const MAX_DOCUMENTS = 32;
const MAX_CONTENT_BYTES = 131072;
const ID = /^[a-z][a-z0-9-]{0,63}$/u;
const WORKFLOW = /^[a-z][a-z0-9_-]{0,63}$/u;
const VAR = /^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/u;
const FIELDS = ['id', 'assetPath', 'name', 'workflow', 'skillPath', 'embedded', 'validateSkillName', 'requiredTemplateVars'];

const object = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value);
const exact = (value: Readonly<Record<string, unknown>>, fields: readonly string[]) => Object.keys(value).every(key => fields.includes(key));

function safeRelativePath(value: unknown, prefix?: string): value is string {
  if (typeof value !== 'string' || value === '' || value.startsWith('/') || /[:\\%?#\u0000-\u001f\u007f]/u.test(value)) return false;
  if (value.split('/').some(part => part === '' || part === '.' || part === '..')) return false;
  return prefix === undefined || value.startsWith(prefix);
}

/** Validates `manifest.agent.systemDocuments`; `fail` reports the first invalid field. */
export function decodeSystemDocuments(value: unknown, fail: (field: string) => never): readonly PluginSystemDocument[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_DOCUMENTS) return fail('agent.systemDocuments');
  const ids = new Set<string>(), paths = new Set<string>();
  return value.map((item, index) => {
    const field = `agent.systemDocuments[${index}]`;
    if (!object(item) || !exact(item, FIELDS)) return fail(field);
    if (typeof item.id !== 'string' || !ID.test(item.id) || ids.has(item.id)) return fail(`${field}.id`);
    ids.add(item.id);
    if (!safeRelativePath(item.assetPath) || (!item.assetPath.startsWith('prompts/') && !item.assetPath.startsWith('skills/')) || paths.has(item.assetPath)) {
      return fail(`${field}.assetPath`);
    }
    paths.add(item.assetPath);
    if (typeof item.name !== 'string' || item.name.trim() === '' || Buffer.byteLength(item.name) > 256) return fail(`${field}.name`);
    if (typeof item.workflow !== 'string' || !WORKFLOW.test(item.workflow)) return fail(`${field}.workflow`);
    const skillPath = item.skillPath === undefined ? null : item.skillPath;
    if (skillPath !== null && !safeRelativePath(skillPath, '.agents/skills/')) return fail(`${field}.skillPath`);
    if (typeof item.embedded !== 'string' || item.embedded.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') === ''
      || item.embedded.includes('\0') || Buffer.byteLength(item.embedded) > MAX_CONTENT_BYTES) return fail(`${field}.embedded`);
    if (item.validateSkillName !== undefined && typeof item.validateSkillName !== 'boolean') return fail(`${field}.validateSkillName`);
    if (item.validateSkillName === true && skillPath === null) return fail(`${field}.validateSkillName`);
    let requiredTemplateVars: readonly string[] | undefined;
    if (item.requiredTemplateVars !== undefined) {
      if (!Array.isArray(item.requiredTemplateVars) || item.requiredTemplateVars.length === 0 || item.requiredTemplateVars.length > 16
        || item.requiredTemplateVars.some(entry => typeof entry !== 'string' || !VAR.test(entry))) {
        return fail(`${field}.requiredTemplateVars`);
      }
      requiredTemplateVars = [...item.requiredTemplateVars];
    }
    return {
      id: item.id, assetPath: item.assetPath, name: item.name, workflow: item.workflow, skillPath, embedded: item.embedded,
      ...(item.validateSkillName === true ? {validateSkillName: true} : {}),
      ...(requiredTemplateVars === undefined ? {} : {requiredTemplateVars}),
    };
  });
}

/** Merges system documents across selected packages; conflicting ids or asset paths are dropped. */
export function collectSystemDocuments(packages: readonly {readonly systemDocuments?: readonly PluginSystemDocument[]}[]): {
  readonly documents: readonly PluginSystemDocument[];
  readonly conflicts: readonly string[];
} {
  const byId = new Map<string, number>(), byPath = new Map<string, number>();
  for (const pkg of packages) {
    for (const doc of pkg.systemDocuments ?? []) {
      byId.set(doc.id, (byId.get(doc.id) ?? 0) + 1);
      byPath.set(doc.assetPath, (byPath.get(doc.assetPath) ?? 0) + 1);
    }
  }
  const documents: PluginSystemDocument[] = [], conflicts = new Set<string>();
  for (const pkg of packages) {
    for (const doc of pkg.systemDocuments ?? []) {
      if ((byId.get(doc.id) ?? 0) > 1 || (byPath.get(doc.assetPath) ?? 0) > 1) {
        conflicts.add(doc.id);
        continue;
      }
      documents.push(doc);
    }
  }
  return {documents: Object.freeze(documents), conflicts: Object.freeze([...conflicts])};
}
