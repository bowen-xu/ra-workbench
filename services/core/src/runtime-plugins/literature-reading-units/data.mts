// Original reading_units/data.rs. Original fourteen-column row precedes optional template lookup.
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {StructuredReadingUnit} from '@research-assistant/workbench-backend-sdk/reading-units';
import type {ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import {ReadingUnitResources} from './resources.mts';
import {ReadingUnitFailure as F} from './failure.mts';
export function text(value: string): DataValue {return {kind: 'text', value};}
export function optional(value: string | null): DataValue {return value === null ? {kind: 'null', value: null} : text(value);}
export class Row {
  private cursor = 0;
  constructor(private readonly values: readonly DataValue[]) {}
  text(): string {const value = this.values[this.cursor++]; if (value?.kind !== 'text') throw new F('codec', {kind: 'codec'}); return value.value;}
  optionalText(): string | null {const value = this.values[this.cursor++]; if (value?.kind === 'text') return value.value; if (value?.kind === 'null') return null; throw new F('codec', {kind: 'codec'});}
  integer(): bigint {const value = this.values[this.cursor++]; if (value?.kind !== 'integer') throw new F('codec', {kind: 'codec'}); return value.value;}
}
export async function first(db: Connection, r: ReadingUnitResources, key: string, args: DataValue[], codecs: readonly ColumnCodec[]): Promise<Row> {let rows; try {rows = await r.read(db, key, args, 'firstOptional', codecs);} catch (cause) {throw F.data(key, cause);} const row = rows.rows[0]; if (row === undefined) throw new F(key, {kind: 'missing'}); return new Row(row);}
export async function unit(db: Connection, r: ReadingUnitResources, id: string): Promise<StructuredReadingUnit> {try {return await readUnit(db, r, id);} catch (cause) {if (!(cause instanceof F)) throw cause; cause.readingUnitId ??= id; throw cause;}}
async function readUnit(db: Connection, r: ReadingUnitResources, id: string): Promise<StructuredReadingUnit> {
  const row = await first(db, r, 'read', [text(id)], ['String', 'OptionalString', 'OptionalString', 'OptionalString', 'OptionalString', 'String', 'String', 'String', 'String', 'String', 'I64', 'I64', 'String', 'String']);
  const value: StructuredReadingUnit = {templateField: null, id: row.text(), projectId: row.optionalText(), projectTitle: row.optionalText(), paperId: row.optionalText(), paperTitle: row.optionalText(), unitKind: row.text(), title: row.text(), body: row.text(), provenanceKind: row.text(), epistemicRole: row.text(), revision: row.integer(), evidenceCount: row.integer(), createdAt: row.text(), updatedAt: row.text()};
  let rows; try {rows = await r.read(db, 'template-read', [text(id)], 'firstOptional', ['String', 'String']);} catch (cause) {throw F.data('template-read', cause);} const template = rows.rows[0]; if (template === undefined) return value; const field = new Row(template); return {...value, templateField: {portraitCandidateId: field.text(), fieldId: field.text()}};
}
