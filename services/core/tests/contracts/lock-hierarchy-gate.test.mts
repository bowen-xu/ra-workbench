/** Static architecture gate for Core's unified lock hierarchy DAG:
 *
 *   L1 contentIo -> L2 SQL-free leaf locks -> L3 DatabaseGuard -> L4 BackendSlot
 *
 * Uses a zero-dependency TypeScript lexer so comments, strings, and template
 * literal text never produce false positives or mask real call sites. */
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {readdir, readFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

interface Token {
  readonly kind: 'ident' | 'punct';
  readonly text: string;
  readonly line: number;
}

function resolveCoreRoot(): string {
  let cursor = path.dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 8; depth++) {
    if (existsSync(path.join(cursor, 'src/plugin-data/slot-scheduler.mts'))) return cursor;
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  throw new Error('Cannot locate services/core root containing src/plugin-data/slot-scheduler.mts');
}

async function collectTsFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, {withFileTypes: true});
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectTsFiles(full));
    } else if (entry.isFile() && (entry.name.endsWith('.mts') || entry.name.endsWith('.ts'))) {
      files.push(full);
    }
  }
  return files.sort();
}

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

/** Strips comments, strings, and template text while retaining identifiers,
 * punctuation, and template `${...}` expression tokens with line numbers. */
function lexTypeScript(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let line = 1;
  const templateBraceDepths: number[] = [];
  let braceDepth = 0;

  const advance = (): string => {
    const ch = source[i++]!;
    if (ch === '\n') line++;
    return ch;
  };

  const skipQuoted = (quote: string): void => {
    while (i < source.length) {
      const ch = advance();
      if (ch === '\\' && i < source.length) {
        advance();
        continue;
      }
      if (ch === quote) return;
    }
  };

  const skipTemplateSegment = (): void => {
    while (i < source.length) {
      const ch = advance();
      if (ch === '\\' && i < source.length) {
        advance();
        continue;
      }
      if (ch === '`') return;
      if (ch === '$' && source[i] === '{') {
        advance();
        braceDepth++;
        templateBraceDepths.push(braceDepth);
        tokens.push({kind: 'punct', text: '{', line});
        return;
      }
    }
  };

  while (i < source.length) {
    const ch = source[i]!;
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      advance();
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      while (i < source.length && source[i] !== '\n') advance();
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      advance();
      advance();
      while (i < source.length) {
        if (source[i] === '*' && source[i + 1] === '/') {
          advance();
          advance();
          break;
        }
        advance();
      }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      advance();
      skipQuoted(ch);
      continue;
    }
    if (ch === '`') {
      advance();
      skipTemplateSegment();
      continue;
    }
    if (isIdentStart(ch)) {
      const startLine = line;
      let text = '';
      while (i < source.length && isIdentPart(source[i]!)) text += advance();
      tokens.push({kind: 'ident', text, line: startLine});
      continue;
    }
    const startLine = line;
    advance();
    if (ch === '{') {
      braceDepth++;
      tokens.push({kind: 'punct', text: ch, line: startLine});
    } else if (ch === '}') {
      tokens.push({kind: 'punct', text: ch, line: startLine});
      if (templateBraceDepths.length > 0 && templateBraceDepths[templateBraceDepths.length - 1] === braceDepth) {
        templateBraceDepths.pop();
        braceDepth--;
        skipTemplateSegment();
      } else {
        braceDepth = Math.max(0, braceDepth - 1);
      }
    } else if (ch === '.' || ch === '(' || ch === ')' || ch === ':' || ch === ';' || ch === '<' || ch === '>' || ch === '?' || ch === '=') {
      tokens.push({kind: 'punct', text: ch, line: startLine});
    }
  }
  return tokens;
}

/** Extracts the brace-delimited body tokens of `class <name>` or `function <name>`. */
function extractBlock(tokens: readonly Token[], keyword: 'class' | 'function', name: string): Token[] | undefined {
  for (let i = 0; i < tokens.length - 1; i++) {
    if (tokens[i]!.kind === 'ident' && tokens[i]!.text === keyword && tokens[i + 1]!.kind === 'ident' && tokens[i + 1]!.text === name) {
      let open = i + 2;
      while (open < tokens.length && tokens[open]!.text !== '{') open++;
      if (open >= tokens.length) return undefined;
      let depth = 0;
      for (let j = open; j < tokens.length; j++) {
        if (tokens[j]!.text === '{') depth++;
        else if (tokens[j]!.text === '}') {
          depth--;
          if (depth === 0) return tokens.slice(open, j + 1);
        }
      }
    }
  }
  return undefined;
}

/** Finds `.method(` property-call sites (including `?.method(`). */
function findMethodCalls(fileLabel: string, tokens: readonly Token[], names: ReadonlySet<string>): string[] {
  const hits: string[] = [];
  for (let i = 1; i < tokens.length - 1; i++) {
    const prev = tokens[i - 1]!;
    const curr = tokens[i]!;
    const next = tokens[i + 1]!;
    if (prev.text === '.' && curr.kind === 'ident' && names.has(curr.text) && next.text === '(') {
      hits.push(`${fileLabel}:${curr.line} (.${curr.text}())`);
    }
  }
  return hits;
}

const CORE_ROOT = resolveCoreRoot();
const CORE_SRC = path.join(CORE_ROOT, 'src');
const PLUGIN_DATA_DIR = path.join(CORE_SRC, 'plugin-data');

test('plugin-data keeps BackendSlot private and centralizes connection acquisition in slot-scheduler.mts', async () => {
  const files = await collectTsFiles(PLUGIN_DATA_DIR);
  assert.ok(files.length > 0, 'plugin-data source directory must not be empty');

  const backendSlotViolations: string[] = [];
  const connectionViolations: string[] = [];
  const directStartViolations: string[] = [];
  let schedulerChecked = false;

  for (const filePath of files) {
    const relative = path.relative(PLUGIN_DATA_DIR, filePath).split(path.sep).join('/');
    const source = await readFile(filePath, 'utf8');
    const tokens = lexTypeScript(source);

    if (relative === 'slot-scheduler.mts') {
      schedulerChecked = true;
      let foundBackendSlot = false;
      for (let i = 0; i < tokens.length - 1; i++) {
        if (tokens[i]!.kind === 'ident' && tokens[i]!.text === 'class' && tokens[i + 1]!.text === 'BackendSlot') {
          foundBackendSlot = true;
          const exported = i > 0 && tokens[i - 1]!.kind === 'ident' && tokens[i - 1]!.text === 'export';
          assert.equal(exported, false, 'BackendSlot must remain private (non-exported) in slot-scheduler.mts');
        }
      }
      assert.equal(foundBackendSlot, true, 'slot-scheduler.mts must define class BackendSlot');

      const schedulerBody = extractBlock(tokens, 'class', 'PluginBackendScheduler');
      assert.ok(schedulerBody !== undefined, 'slot-scheduler.mts must define PluginBackendScheduler');
      const publicMethods: string[] = [];
      let braceDepth = 0;
      let parenDepth = 0;
      for (let i = 0; i < schedulerBody.length; i++) {
        const tok = schedulerBody[i]!;
        if (tok.text === '{') {braceDepth++; continue;}
        if (tok.text === '}') {braceDepth--; continue;}
        if (tok.text === '(') {parenDepth++; continue;}
        if (tok.text === ')') {parenDepth = Math.max(0, parenDepth - 1); continue;}
        if (braceDepth !== 1 || parenDepth !== 0 || tok.kind !== 'ident') continue;
        // Method declarations appear only at member-start positions (`{`, `;`, `}`, or modifiers).
        const prev1 = schedulerBody[i - 1]?.text;
        const prev2 = schedulerBody[i - 2]?.text;
        if (prev1 === ':' || prev1 === '=' || prev1 === '.' || prev1 === 'new') continue;
        const memberStart = prev1 === '{' || prev1 === '}' || prev1 === ';'
          || prev1 === 'async' || prev1 === 'public' || prev1 === 'private' || prev1 === 'protected' || prev1 === 'static';
        if (!memberStart) continue;
        const next = schedulerBody[i + 1];
        if (next === undefined || (next.text !== '(' && next.text !== '<')) continue;
        if (tok.text === 'constructor') continue;
        const isPrivate = prev1 === 'private' || prev2 === 'private' || prev1 === 'protected' || prev2 === 'protected';
        if (!isPrivate) publicMethods.push(tok.text);
      }
      assert.deepEqual(
        publicMethods.sort(),
        ['shutdownAll', 'withNestedReadSlot', 'withPureTransformSlot', 'withTransactionalSlot'],
        'PluginBackendScheduler must expose only its 4 controlled slot entries',
      );
      continue;
    }

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.kind === 'ident' && tok.text === 'BackendSlot') {
        backendSlotViolations.push(`${relative}:${tok.line}`);
      }
      if (i > 0 && i < tokens.length - 1 && tokens[i - 1]!.text === '.' && tok.kind === 'ident' && tok.text === 'connection' && tokens[i + 1]!.text === '(') {
        connectionViolations.push(`${relative}:${tok.line}`);
      }
      if (i >= 2 && i < tokens.length - 1
        && tokens[i - 2]!.kind === 'ident' && tokens[i - 2]!.text === 'PluginBackend'
        && tokens[i - 1]!.text === '.' && tok.kind === 'ident' && tok.text === 'start'
        && tokens[i + 1]!.text === '(') {
        directStartViolations.push(`${relative}:${tok.line}`);
      }
    }
  }

  assert.equal(schedulerChecked, true, 'slot-scheduler.mts must exist under src/plugin-data');
  assert.deepEqual(backendSlotViolations, [], 'Only slot-scheduler.mts may reference BackendSlot');
  assert.deepEqual(connectionViolations, [], 'Only slot-scheduler.mts may call .connection() inside plugin-data');
  assert.deepEqual(directStartViolations, [], 'Only slot-scheduler.mts may call PluginBackend.start() inside plugin-data');
});

test('transactional participants and L3 helpers never call contentRead() or contentWrite()', async () => {
  const forbidden = new Set(['contentRead', 'contentWrite']);
  const participantDir = path.join(PLUGIN_DATA_DIR, 'participants');
  const participantFiles = await collectTsFiles(participantDir);
  assert.ok(participantFiles.length > 0, 'participants directory must not be empty');

  const violations: string[] = [];
  for (const filePath of participantFiles) {
    const tokens = lexTypeScript(await readFile(filePath, 'utf8'));
    violations.push(...findMethodCalls(`participants/${path.basename(filePath)}`, tokens, forbidden));
  }

  const publicationTokens = lexTypeScript(await readFile(path.join(CORE_SRC, 'agent/workspace-submission/workspace/publication.mts'), 'utf8'));
  const publishBody = extractBlock(publicationTokens, 'function', 'publishRevisionInTransaction');
  assert.ok(publishBody !== undefined, 'publishRevisionInTransaction must exist');
  violations.push(...findMethodCalls('publishRevisionInTransaction', publishBody, forbidden));

  const structuredTokens = lexTypeScript(await readFile(path.join(CORE_SRC, 'ai/structured-support.mts'), 'utf8'));
  const imagesBody = extractBlock(structuredTokens, 'class', 'StoredSubmissionImages');
  assert.ok(imagesBody !== undefined, 'StoredSubmissionImages must exist');
  violations.push(...findMethodCalls('StoredSubmissionImages', imagesBody, forbidden));

  assert.deepEqual(violations, [], 'L3 transactional code must receive ContentAccessToken rather than acquiring contentIo');
});

test('ContentAccessToken issuance is sealed to AppStore and backendEnvironment stays SQL-free', async () => {
  const allSrcFiles = await collectTsFiles(CORE_SRC);
  const issuerViolations: string[] = [];
  const allowedIssuers = new Set(['storage/content-access.mts', 'storage/app-store.mts']);
  for (const filePath of allSrcFiles) {
    const relative = path.relative(CORE_SRC, filePath).split(path.sep).join('/');
    if (allowedIssuers.has(relative)) continue;
    const tokens = lexTypeScript(await readFile(filePath, 'utf8'));
    for (const tok of tokens) {
      if (tok.kind === 'ident' && tok.text === 'issueContentLease') {
        issuerViolations.push(`${relative}:${tok.line}`);
      }
    }
  }
  assert.deepEqual(issuerViolations, [], 'Only AppStore may mint ContentAccessToken via issueContentLease');

  const serviceSource = await readFile(path.join(PLUGIN_DATA_DIR, 'service.mts'), 'utf8');
  const envOptionMatch = serviceSource.match(/readonly\s+backendEnvironment\??\s*:[^;]+;/u);
  assert.ok(envOptionMatch !== null, 'PluginDataService options must declare backendEnvironment');
  assert.doesNotMatch(envOptionMatch[0], /\b(AppStore|Connection)\b/u, 'backendEnvironment must stay L2 SQL-free without AppStore/Connection');

  const bundleScript = await readFile(path.resolve(CORE_ROOT, '../../scripts/bundle-core-entry.mts'), 'utf8');
  assert.match(bundleScript, /'@research-assistant\/tiny-skia'/u, 'bundle-core-entry.mts must keep @research-assistant/tiny-skia external');
});

/** Extracts balanced `(...)` argument tokens for every `.methodName(` call. */
function extractMethodCallArgs(tokens: readonly Token[], methodName: string): {line: number; tokens: Token[]}[] {
  const calls: {line: number; tokens: Token[]}[] = [];
  for (let i = 1; i < tokens.length - 1; i++) {
    if (tokens[i - 1]!.text !== '.' || tokens[i]!.kind !== 'ident' || tokens[i]!.text !== methodName || tokens[i + 1]!.text !== '(') {
      continue;
    }
    let depth = 0;
    for (let j = i + 1; j < tokens.length; j++) {
      if (tokens[j]!.text === '(') depth++;
      else if (tokens[j]!.text === ')') {
        depth--;
        if (depth === 0) {
          calls.push({line: tokens[i]!.line, tokens: tokens.slice(i + 2, j)});
          break;
        }
      }
    }
  }
  return calls;
}

/** Finds direct function or method calls matching `names`. */
function findAnyCalls(fileLabel: string, tokens: readonly Token[], names: ReadonlySet<string>): string[] {
  const hits: string[] = [];
  for (let i = 0; i < tokens.length - 1; i++) {
    const curr = tokens[i]!;
    const next = tokens[i + 1]!;
    if (curr.kind === 'ident' && names.has(curr.text) && next.text === '(') {
      hits.push(`${fileLabel}:${curr.line} (${curr.text}())`);
    }
  }
  return hits;
}

test('L1 contentWrite paths use lexical withContentWrite and never invoke scope confirmations inside the write lock', async () => {
  const allSrcFiles = await collectTsFiles(CORE_SRC);
  const bareContentWriteViolations: string[] = [];
  const reentryScopeViolations: string[] = [];
  const scopeConfirmHelpers = new Set([
    'confirmBinding',
    'confirmBoundWorkspace',
    'confirmAdmitted',
    'confirmChangeSetOf',
    'confirmScope',
    'askScope',
    'confirmedScope',
    'confirmSubmissionWorkspace',
    'confirmBoundKind',
  ]);

  for (const filePath of allSrcFiles) {
    const relative = path.relative(CORE_SRC, filePath).split(path.sep).join('/');
    const tokens = lexTypeScript(await readFile(filePath, 'utf8'));
    if (relative !== 'storage/app-store.mts') {
      bareContentWriteViolations.push(...findMethodCalls(relative, tokens, new Set(['contentWrite'])));
    }
    for (const call of extractMethodCallArgs(tokens, 'withContentWrite')) {
      reentryScopeViolations.push(...findAnyCalls(`${relative} (withContentWrite@${call.line})`, call.tokens, scopeConfirmHelpers));
    }
  }

  const publicationTokens = lexTypeScript(await readFile(path.join(CORE_SRC, 'agent/workspace-submission/workspace/publication.mts'), 'utf8'));
  const stagedBody = extractBlock(publicationTokens, 'function', 'publishStagedChanges');
  assert.ok(stagedBody !== undefined, 'publishStagedChanges must exist');
  reentryScopeViolations.push(...findAnyCalls('publishStagedChanges', stagedBody, scopeConfirmHelpers));
  reentryScopeViolations.push(...findMethodCalls('publishStagedChanges', stagedBody, new Set(['contentRead', 'contentWrite', 'withContentWrite'])));

  assert.deepEqual(bareContentWriteViolations, [], 'Core production code must use AppStore.withContentWrite() so lexical L1 re-entry protection is always active');
  assert.deepEqual(reentryScopeViolations, [], 'Code holding L1 contentWrite must never invoke plugin scope confirmations (which acquire L1 contentRead)');
});
