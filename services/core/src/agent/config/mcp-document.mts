// Original resource_management.rs save_mcp, Workbench c54f796.
// Finite MCP edit over the public TOML AST, preserving source decorations.
// Hash input follows the pinned toml_edit 0.25.13 Table Display contract:
// visible values and dotted children, without the table header or nested tables.
// Format adaptation: toml-rs/toml, MIT; see services/core/THIRD_PARTY_NOTICES.md.
import { createHash } from 'node:crypto';
import { parseForESLint, getStaticTOMLValue, traverseNodes, type AST } from 'toml-eslint-parser';

interface Statement {
  readonly path: readonly string[];
  readonly start: number;
  readonly end: number;
  readonly container: readonly string[];
  readonly node: AST.TOMLKeyValue | AST.TOMLTable;
}

interface KeyFormat {
  readonly representation: string;
  readonly prefix: string;
  readonly suffix: string;
}

interface ValueRecord {
  readonly statement: Statement & {
    readonly node: AST.TOMLKeyValue;
  };
  readonly keys: readonly AST.TOMLKey['keys'][number][];
}

interface Branch {
  readonly format: KeyFormat;
  readonly children: Map<string, Branch>;
  value: ValueRecord | null;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

function invalid(): never {
  throw new SyntaxError('Invalid MCP configuration document');
}

function startsWith(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.every((key, index) => path[index] === key);
}

function lineEnd(source: string, offset: number): number {
  const newline = source.indexOf('\n', offset);
  return newline < 0 ? source.length : newline + 1;
}

function statements(source: string): Statement[] {
  const ast = parseForESLint(source, { tomlVersion: '1.1' }).ast;
  traverseNodes(ast, {
    enterNode(node) {
      if (node.type === 'TOMLValue' && node.kind === 'integer' && (node.bigint < -9223372036854775808n || node.bigint > 9223372036854775807n)) {
        invalid();
      }
    },
    leaveNode() { },
  });
  const result: Statement[] = [];
  let cursor = 0;
  function assignment(node: AST.TOMLKeyValue, container: readonly string[]): void {
    const end = lineEnd(source, node.range[1]);
    result.push({
      path: [...container, ...getStaticTOMLValue(node.key)],
      container,
      node,
      start: cursor,
      end,
    });
    cursor = end;
  }
  for (const node of ast.body[0].body) {
    if (node.type === 'TOMLKeyValue') {
      assignment(node, []);
    } else {
      const path = getStaticTOMLValue(node.key);
      const end = lineEnd(source, node.key.range[1]);
      result.push({
        path,
        container: [],
        node,
        start: cursor,
        end,
      });
      cursor = end;
      for (const child of node.body)
        assignment(child, path);
    }
  }
  return result;
}

function valueRecords(items: readonly Statement[], server: string): ValueRecord[] {
  const output: ValueRecord[] = [];
  for (const statement of items) {
    if (statement.node.type !== 'TOMLKeyValue' || statement.container.length > 2 || !startsWith(statement.path, ['servers', server]) || statement.path[2] === 'revision') {
      continue;
    }
    const prefix = 2 - statement.container.length;
    output.push({
      statement: { ...statement, node: statement.node },
      keys: statement.node.key.keys.slice(prefix),
    });
  }
  return output;
}

function tableBody(source: string, records: readonly ValueRecord[]): string {
  const root = new Map<string, Branch>();
  for (const record of records) {
    let children = root;
    for (const [index, key] of record.keys.entries()) {
      const name = getStaticTOMLValue(key);
      const previous = record.keys[index - 1];
      const next = record.keys[index + 1];
      const before = previous === undefined ? '' : source.slice(previous.range[1], key.range[0]);
      const after = next === undefined ? '' : source.slice(key.range[1], next.range[0]);
      let branch = children.get(name);
      if (branch === undefined) {
        branch = {
          format: {
            representation: source.slice(...key.range),
            prefix: before.slice(before.indexOf('.') + 1),
            suffix: after.slice(0, after.indexOf('.')),
          },
          children: new Map(),
          value: null,
        };
        children.set(name, branch);
      }
      if (next === undefined)
        branch.value = record;
      children = branch.children;
    }
  }
  let output = '';
  function visit(children: ReadonlyMap<string, Branch>, path: readonly KeyFormat[]): void {
    for (const branch of children.values()) {
      const keys = [...path, branch.format], record = branch.value;
      if (record !== null) {
        const { statement } = record, node = statement.node;
        output += source.slice(statement.start, node.range[0]);
        for (const [index, key] of keys.entries()) {
          output += (index === 0 ? '' : '.' + key.prefix) + key.representation + (index + 1 === keys.length ? '' : key.suffix);
        }
        const suffix = source.slice(node.key.range[1], statement.end).replace(/\r?\n$/u, '');
        output += suffix + '\n';
      } else {
        visit(branch.children, keys);
      }
    }
  }
  visit(root, []);
  return output;
}
/** Replace each server's revision without changing its command, URL or handles. */
export function rotateMcpRevisions(source: string): string {
  const items = statements(source);
  const servers = new Set<string>();
  const edits: Edit[] = [];
  for (const item of items) {
    if (item.path[0] !== 'servers')
      continue;
    if (item.node.type === 'TOMLKeyValue' && item.path.length <= 2 || item.node.type === 'TOMLTable' && item.node.kind === 'array' && item.path.length <= 2) {
      invalid();
    }
    const id = item.path[1];
    if (id !== undefined)
      servers.add(id);
  }
  for (const server of servers) {
    const prefix = ['servers', server];
    const own = items.filter(item => startsWith(item.path, prefix));
    const records = valueRecords(items, server);
    const hash = createHash('sha256').update(tableBody(source, records)).digest('hex');
    for (const item of own) {
      if (item.path[2] === 'revision') {
        edits.push({
          start: item.start,
          end: item.end,
          text: '',
        });
      }
    }
    const header = own.find(item => item.node.type === 'TOMLTable' && item.path.length === 2);
    let offset: number;
    let keyPrefix = '';
    if (header !== undefined) {
      const body = own.filter(item => item.node.type === 'TOMLKeyValue' && item.container.length === 2);
      offset = body.at(-1)?.end ?? header.end;
    } else {
      const dotted = own.filter(item => item.node.type === 'TOMLKeyValue' && item.container.length < 2);
      const first = dotted[0];
      if (first === undefined || first.node.type !== 'TOMLKeyValue')
        invalid();
      const relativeKey = first.node.key.keys[2 - first.container.length];
      if (relativeKey === undefined)
        invalid();
      keyPrefix = source.slice(first.node.key.range[0], relativeKey.range[0]);
      offset = dotted.at(-1)?.end ?? first.end;
    }
    let preceding = offset;
    for (;;) {
      const removed = edits.find(edit => edit.text === '' && edit.end === preceding);
      if (removed === undefined)
        break;
      preceding = removed.start;
    }
    const newline = preceding > 0 && source[preceding - 1] !== '\n' ? '\n' : '';
    edits.push({
      start: offset,
      end: offset,
      text: `${newline}${keyPrefix}revision = "${hash}"\n`,
    });
  }
  edits.sort((left, right) => right.start - left.start || right.end - left.end);
  for (const edit of edits) {
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  }
  return source;
}
