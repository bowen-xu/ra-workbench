/** The names of the common table expressions one SQL text defines.
 *
 * While a statement with a common table expression is compiled, SQLite reports
 * the expression's name where it otherwise names the trigger or view whose SQL
 * is running. Core trusts that name to tell Core's SQL from a plugin's, so it
 * must know which names a statement defines itself: an expression that took the
 * name of a registered Core trigger or view would otherwise run its body with
 * Core's privileges.
 *
 * Returns null when a WITH clause is not in the form understood here; callers
 * must then refuse the text. */

type Kind = 'word' | 'name' | 'string' | 'number' | 'param' | 'punct';
interface Token {readonly kind: Kind; readonly text: string}

const CACHE_LIMIT = 256;
const cache = new Map<string, readonly string[] | null>();

export function cteNames(sql: string): readonly string[] | null {
  const cached = cache.get(sql);
  if (cached !== undefined) return cached;
  const result = scan(sql);
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  cache.set(sql, result);
  return result;
}

function scan(sql: string): readonly string[] | null {
  const list = [...tokens(sql)];
  const names = new Set<string>();
  for (let index = 0; index < list.length; index += 1) {
    if (!isWord(list[index], 'with')) continue;
    // WITH [RECURSIVE] name [(columns)] AS [NOT] [MATERIALIZED] (select), ...
    let cursor = index + 1;
    if (isWord(list[cursor], 'recursive')) cursor += 1;
    for (;;) {
      const name = list[cursor];
      if (name === undefined || (name.kind !== 'word' && name.kind !== 'name')) return null;
      // SQLite compares identifiers without regard to case, quoted or not.
      names.add(name.text.toLowerCase());
      const columns = afterParens(list, cursor + 1);
      if (columns === null || !isWord(list[columns], 'as')) return null;
      cursor = columns + 1;
      if (isWord(list[cursor], 'not')) cursor += 1;
      if (isWord(list[cursor], 'materialized')) cursor += 1;
      // The body is mandatory and parenthesized.
      if (list[cursor]?.text !== '(') return null;
      const body = afterParens(list, cursor);
      if (body === null) return null;
      if (list[body]?.text !== ',') break;
      cursor = body + 1;
    }
    // A nested WITH inside a body is found by the loop below like any other.
  }
  return [...names];
}

function isWord(token: Token | undefined, word: string): boolean {
  return token?.kind === 'word' && token.text === word;
}

/** The index after a parenthesized group starting at `open`, or `open` itself
 * when nothing is parenthesized there; null when it never closes. */
function afterParens(list: readonly Token[], open: number): number | null {
  if (list[open]?.text !== '(') return open;
  let depth = 0;
  for (let index = open; index < list.length; index += 1) {
    const text = list[index]!.text;
    if (text === '(') depth += 1;
    else if (text === ')' && (depth -= 1) === 0) return index + 1;
  }
  return null;
}

const LETTER = /[A-Za-z_\u0080-\uffff]/u;
const WORD_TAIL = /[A-Za-z0-9_$\u0080-\uffff]/u;
const DIGIT = /[0-9]/u;

/** SQLite tokens as far as WITH detection needs them. Words are lower-cased;
 * quoted names keep their spelling with doubled quote characters collapsed. */
function* tokens(sql: string): Generator<Token> {
  let index = 0;
  const at = (offset = 0): string => sql.charAt(index + offset);
  while (index < sql.length) {
    const char = sql[index++]!;
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f' || char === '\v') continue;
    if (char === '-' && at() === '-') {
      const end = sql.indexOf('\n', index);
      index = end < 0 ? sql.length : end + 1;
      continue;
    }
    if (char === '/' && at() === '*') {
      const end = sql.indexOf('*/', index + 1);
      index = end < 0 ? sql.length : end + 2;
      continue;
    }
    if ((char === 'x' || char === 'X') && at() === "'") {index += 1; quoted(sql, index, "'"); continue;}
    if (char === "'" || char === '"' || char === '`' || char === '[') {
      const close = char === '[' ? ']' : char;
      const [text, end] = quoted(sql, index, close);
      index = end;
      yield char === "'" ? {kind: 'string', text} : {kind: 'name', text};
      continue;
    }
    if (LETTER.test(char)) {
      let end = index;
      while (end < sql.length && WORD_TAIL.test(sql[end]!)) end += 1;
      yield {kind: 'word', text: sql.slice(index - 1, end).toLowerCase()};
      index = end;
      continue;
    }
    if (DIGIT.test(char)) {
      let end = char === '0' && (at() === 'x' || at() === 'X') ? index + 1 : index;
      while (end < sql.length && /[0-9A-Fa-f_]/u.test(sql[end]!)) end += 1;
      while (end < sql.length && (sql[end] === '.' || DIGIT.test(sql[end]!))) end += 1;
      if ((sql[end - 1] === 'e' || sql[end - 1] === 'E') && (sql[end] === '+' || sql[end] === '-')) end += 1;
      while (end < sql.length && DIGIT.test(sql[end]!)) end += 1;
      index = end;
      yield {kind: 'number', text: ''};
      continue;
    }
    if (char === '?' || char === ':' || char === '@' || char === '$') {
      let end = index;
      while (end < sql.length && /[A-Za-z0-9_$:]/u.test(sql[end]!)) end += 1;
      index = end;
      yield {kind: 'param', text: ''};
      continue;
    }
    yield {kind: 'punct', text: char};
  }
}

/** The text of a quoted run whose opening quote was just before `from`, and
 * the index after its closing quote. An unterminated quote ends with the text;
 * SQLite reports a syntax error for it. */
function quoted(sql: string, from: number, close: string): readonly [string, number] {
  let text = '';
  for (let index = from; index < sql.length; index += 1) {
    if (sql.charAt(index) !== close) {text += sql.charAt(index); continue;}
    if (sql.charAt(index + 1) === close) {text += close; index += 1; continue;}
    return [text, index + 1];
  }
  return [text, sql.length];
}
