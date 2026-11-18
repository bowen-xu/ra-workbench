/** Full original type4 tokenizer and bounded stack evaluator (MIT). */
import {max} from '../../tf-match/f64.mts';
export type PsOp = {kind: 'Num'; value: number} | {kind: 'Op'; op: string} | {kind: 'Block'; start: number; end: number};
const OPS = ['abs', 'add', 'atan', 'ceiling', 'cos', 'cvi', 'cvr', 'div', 'exp', 'floor', 'idiv', 'ln', 'log', 'mod', 'mul', 'neg', 'round', 'sin', 'sqrt', 'sub', 'truncate', 'and', 'bitshift', 'eq', 'false', 'ge', 'gt', 'le', 'lt', 'ne', 'not', 'or', 'true', 'xor', 'if', 'ifelse', 'copy', 'dup', 'exch', 'index', 'pop', 'roll'];
export function parsePostscript(source: Uint8Array): PsOp[] | null {
  const tokens: string[] = []; let current = '';
  const flush = (): void => {if (current !== '') {tokens.push(current); current = '';}};
  for (const character of new TextDecoder().decode(source)) {
    if (character === '{' || character === '}') {flush(); tokens.push(character);}
    else if (/\p{White_Space}/u.test(character)) flush();
    else current += character;
  }
  flush();
  const output: PsOp[] = [], position = {value: tokens[0] === '{' ? 1 : 0};
  return parsePsSequence(tokens, position, output, 0) ? output : null;
}
function parseFloatToken(token: string): number | null {
  if (/^[+-]?inf(?:inity)?$/iu.test(token)) return token.startsWith('-') ? -Infinity : Infinity;
  if (/^[+-]?nan$/iu.test(token)) return NaN;
  return /^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/u.test(token) ? Number(token) : null;
}
function parsePsSequence(tokens: readonly string[], position: {value: number}, output: PsOp[], depth: number): boolean {
  if (depth > 64) return false;
  while (position.value < tokens.length) {
    const token = tokens[position.value++]!;
    if (token === '}') return true;
    if (token === '{') {
      const marker = output.length; output.push({kind: 'Block', start: 0, end: 0});
      if (!parsePsSequence(tokens, position, output, depth + 1)) return false;
      output[marker] = {kind: 'Block', start: marker + 1, end: output.length};
    } else {
      const value = parseFloatToken(token);
      if (value !== null) output.push({kind: 'Num', value});
      else if (OPS.includes(token)) output.push({kind: 'Op', op: token});
      else return false;
    }
  }
  return true;
}
const I64_MIN = -0x8000_0000_0000_0000n, I64_MAX = 0x7fff_ffff_ffff_ffffn;
const i64 = (value: number): bigint => Number.isNaN(value) ? 0n : value <= Number(I64_MIN) ? I64_MIN : value >= Number(I64_MAX) ? I64_MAX : BigInt(Math.trunc(value));
const usize = (value: number): number => Number.isNaN(value) ? 0 : Math.min(Number(0xffff_ffff_ffff_ffffn), Math.max(0, Math.trunc(value)));
const round = (value: number): number => Math.sign(value) * Math.round(Math.abs(value));
export function execPostscript(program: readonly PsOp[], start: number, end: number, stack: number[], depth: number): void {
  if (depth > 64) return;
  let index = start;
  const blocks: [number, number][] = [], pop = (): number => stack.pop() ?? 0;
  while (index < end) {
    if (stack.length > 1000) return;
    const item = program[index]; if (item === undefined) throw new RangeError('original PostScript program slice');
    if (item.kind === 'Num') stack.push(item.value);
    else if (item.kind === 'Block') {blocks.push([item.start, item.end]); index = item.end; continue;}
    else switch (item.op) {
      case 'if': {const condition = pop() !== 0, block = blocks.pop(); if (condition && block !== undefined) execPostscript(program, block[0], block[1], stack, depth + 1); blocks.length = 0; break;}
      case 'ifelse': {const condition = pop() !== 0, second = blocks.pop(), first = blocks.pop(); if (first !== undefined && second !== undefined) {const block = condition ? first : second; execPostscript(program, block[0], block[1], stack, depth + 1);} blocks.length = 0; break;}
      case 'abs': stack.push(Math.abs(pop())); break;
      case 'add': {const b = pop(), a = pop(); stack.push(a + b); break;}
      case 'sub': {const b = pop(), a = pop(); stack.push(a - b); break;}
      case 'mul': {const b = pop(), a = pop(); stack.push(a * b); break;}
      case 'div': {const b = pop(), a = pop(); stack.push(b !== 0 ? a / b : 0); break;}
      case 'idiv': case 'mod': {
        const b = i64(pop()), a = i64(pop());
        if (a === I64_MIN && b === -1n) throw new RangeError('original signed division overflow');
        stack.push(b === 0n ? 0 : Number(item.op === 'idiv' ? a / b : a % b)); break;
      }
      case 'neg': stack.push(-pop()); break;
      case 'atan': {const denominator = pop(), numerator = pop(); let degrees = Math.atan2(numerator, denominator) * 180 / Math.PI; if (degrees < 0) degrees += 360; stack.push(degrees); break;}
      case 'ceiling': stack.push(Math.ceil(pop())); break;
      case 'floor': stack.push(Math.floor(pop())); break;
      case 'round': stack.push(round(pop())); break;
      case 'truncate': case 'cvi': stack.push(Math.trunc(pop())); break;
      case 'cvr': break;
      case 'cos': stack.push(Math.cos(pop() * Math.PI / 180)); break;
      case 'sin': stack.push(Math.sin(pop() * Math.PI / 180)); break;
      case 'sqrt': stack.push(Math.sqrt(max(pop(), 0))); break;
      case 'exp': {const exponent = pop(), base = pop(); stack.push(base ** exponent); break;}
      case 'ln': {const a = pop(); stack.push(a > 0 ? Math.log(a) : 0); break;}
      case 'log': {const a = pop(); stack.push(a > 0 ? Math.log10(a) : 0); break;}
      case 'dup': stack.push(stack.at(-1) ?? 0); break;
      case 'pop': stack.pop(); break;
      case 'exch': {const b = pop(), a = pop(); stack.push(b, a); break;}
      case 'copy': {const count = usize(max(pop(), 0)), length = stack.length; if (count <= length) for (let offset = 0; offset < count; offset++) stack.push(stack[length - count + offset]!); break;}
      case 'index': {const count = usize(max(pop(), 0)), length = stack.length; stack.push(count < length ? stack[length - 1 - count]! : 0); break;}
      case 'roll': {const turns = i64(pop()), count = usize(max(pop(), 0)), length = stack.length; if (count > 0 && count <= length) {const size = BigInt(count), distance = Number((turns % size + size) % size), values = stack.splice(length - count); stack.push(...values.slice(count - distance), ...values.slice(0, count - distance));} break;}
      case 'eq': case 'ne': case 'gt': case 'ge': case 'lt': case 'le': {const b = pop(), a = pop(); const result = item.op === 'eq' ? a === b : item.op === 'ne' ? a !== b : item.op === 'gt' ? a > b : item.op === 'ge' ? a >= b : item.op === 'lt' ? a < b : a <= b; stack.push(result ? 1 : 0); break;}
      case 'and': case 'or': case 'xor': {const b = i64(pop()), a = i64(pop()); stack.push(Number(item.op === 'and' ? a & b : item.op === 'or' ? a | b : a ^ b)); break;}
      case 'not': {const a = pop(); stack.push(a === 0 ? 1 : a === 1 ? 0 : Number(BigInt.asIntN(64, ~i64(a)))); break;}
      case 'bitshift': {const shift = i64(pop()), a = i64(pop()); stack.push(Number(shift >= 0n ? BigInt.asIntN(64, a << (shift > 63n ? 63n : shift)) : a >> (-shift > 63n ? 63n : -shift))); break;}
      case 'true': stack.push(1); break;
      case 'false': stack.push(0); break;
    }
    index++;
  }
}
