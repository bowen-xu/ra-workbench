/** Original semantic-engine/src/store.rs over the selected official Node-API SDK. */
import { connect, makeArrowTable } from '@lancedb/lancedb';
import type { Connection, Table } from '@lancedb/lancedb';
import { Field, FixedSizeList, Float32, Int64, Schema, Utf8 } from 'apache-arrow';
import type { Table as ArrowTable } from 'apache-arrow';
import { semanticNamespaceTableName } from '@research-assistant/semantic-engine-api';
import type { SemanticNamespace, SemanticVectorRow, SemanticVectorSearchHit, StoredVectorMetadata, VectorWriteReceipt } from '@research-assistant/semantic-engine-api';
import { toU64 } from '@research-assistant/workbench-backend-sdk/integers';
import { EngineError } from './error.mts';

export class LanceDbStore {
  private constructor(private readonly database: Connection, private readonly table: Table,
    private readonly schema: Schema, private readonly dimension: number) {}
  static async open(path: string, namespace: SemanticNamespace, dimension: bigint): Promise<LanceDbStore> {
    if (dimension === 0n || dimension > 65_536n || dimension < 0n) throw new EngineError('InvalidInput', 'vector dimension is out of range');
    let database: Connection;
    try { database = await connect(path); }
    catch (cause) { throw new EngineError('LanceDb', '', { cause }); }
    let table: Table | undefined;
    try {
      const schema = vectorSchema(Number(dimension)), name = semanticNamespaceTableName(namespace), names = await database.tableNames();
      table = names.includes(name) ? await database.openTable(name) : await database.createEmptyTable(name, schema);
      if (!sameSchema(await table.schema(), schema)) throw new EngineError('IncompatibleSchema');
      return new LanceDbStore(database, table, schema, Number(dimension));
    } catch (cause) { table?.close(); database.close(); if (cause instanceof EngineError) throw cause; throw new EngineError('LanceDb', '', { cause }); }
  }
  ensureReady(): Promise<bigint> { return this.version(); }
  async upsert(row: SemanticVectorRow): Promise<VectorWriteReceipt> {
    this.validateRow(row);
    try {
      const result = await this.table.mergeInsert('row_id').whenMatchedUpdateAll().whenNotMatchedInsertAll().execute(this.batch(row));
      return { dataset_version: toU64(result.version), inserted_rows: toU64(result.numInsertedRows), updated_rows: toU64(result.numUpdatedRows) };
    } catch (cause) { if (cause instanceof EngineError) throw cause; throw new EngineError('LanceDb', '', { cause }); }
  }
  async contains(rowId: string, inputSha256: string): Promise<boolean> {
    if (!validId(rowId) || !validHash(inputSha256)) throw new EngineError('InvalidInput', 'vector row identity is invalid');
    try {
      const rows = await this.table.query().where(`row_id = ${literal(rowId)} and input_sha256 = ${literal(inputSha256)}`).limit(1).toArrow();
      return rows.numRows === 1;
    } catch (cause) { throw new EngineError('LanceDb', '', { cause }); }
  }
  async listMetadata(): Promise<StoredVectorMetadata[]> {
    const datasetVersion = await this.version();
    let rows: ArrowTable;
    try { rows = await this.table.query().toArrow(); }
    catch (cause) { throw new EngineError('LanceDb', '', { cause }); }
    const rowIds = stringColumn(rows, 'row_id'), hashes = stringColumn(rows, 'input_sha256'), vectors = rows.getChild('vector');
    if (!vectors || !isArrowType(vectors.type, 16) || !isArrowType(vectors.type.valueType, 3)) throw new EngineError('IncompatibleSchema');
    const metadata: StoredVectorMetadata[] = [];
    for (let index = 0; index < rows.numRows; index++) {
      const vector = vectors.get(index); if (!vector) throw new EngineError('IncompatibleSchema');
      let sum = Math.fround(0);
      for (const value of vector) sum = Math.fround(sum + Math.fround(value * value));
      const norm = Math.fround(Math.sqrt(sum)); if (!Number.isFinite(norm)) throw new EngineError('IncompatibleSchema');
      const rowId = rowIds.get(index), hash = hashes.get(index);
      if (typeof rowId !== 'string' || typeof hash !== 'string') throw new EngineError('IncompatibleSchema');
      metadata.push({ row_id: rowId, input_sha256: hash, vector_norm: norm, dataset_version: datasetVersion });
    }
    return metadata;
  }
  async search(query: readonly number[], limit: bigint): Promise<SemanticVectorSearchHit[]> {
    const vector = Float32Array.from(query);
    if (vector.length !== this.dimension || vector.some(value => !Number.isFinite(value)) || limit === 0n || limit > 1000n || limit < 0n) throw new EngineError('InvalidInput', 'query vector or limit is invalid');
    let rows: ArrowTable;
    try { rows = await this.table.vectorSearch(vector).distanceType('cosine').limit(Number(limit)).toArrow(); }
    catch (cause) { throw new EngineError('LanceDb', '', { cause }); }
    if (rows.numRows === 0) return [];
    const ids = stringColumn(rows, 'row_id'), representations = stringColumn(rows, 'representation_id'), subjects = stringColumn(rows, 'subject_id');
    const revisions = rows.getChild('subject_revision'), distances = rows.getChild('_distance');
    if (!revisions || !isArrowType(revisions.type, 2) || !distances || !isArrowType(distances.type, 3)) throw new EngineError('IncompatibleSchema');
    const hits: SemanticVectorSearchHit[] = [];
    for (let index = 0; index < rows.numRows; index++) {
      const rowId = ids.get(index), representationId = representations.get(index), subjectId = subjects.get(index), revision = revisions.get(index), distance = distances.get(index);
      if (typeof rowId !== 'string' || typeof representationId !== 'string' || typeof subjectId !== 'string' || typeof revision !== 'bigint' || typeof distance !== 'number' || !Number.isFinite(distance)) throw new EngineError('IncompatibleSchema');
      hits.push({ row_id: rowId, representation_id: representationId, subject_id: subjectId, subject_revision: revision, distance });
    }
    // LanceDB's nearest-neighbour implementation does not promise a stable
    // order for equal distances across versions or storage backends.  The
    // original Core query contract exposes a deterministic sequence, so keep
    // the engine's distance ordering and use the immutable row identity as a
    // tie-breaker before the result crosses the Node boundary.
    hits.sort((left, right) => left.distance < right.distance ? -1 : left.distance > right.distance ? 1
      : left.row_id < right.row_id ? -1 : left.row_id > right.row_id ? 1 : 0);
    return hits;
  }
  async delete(rowId: string): Promise<bigint> {
    if (!validId(rowId)) throw new EngineError('InvalidInput', 'vector row ID is invalid');
    try { await this.table.delete(`row_id = ${literal(rowId)}`); }
    catch (cause) { throw new EngineError('LanceDb', '', { cause }); }
    return this.version();
  }
  private validateRow(row: SemanticVectorRow): void {
    if (!validId(row.row_id) || !hasText(row.representation_id) || !hasText(row.subject_kind) || !hasText(row.subject_id) || row.subject_revision < 1n
      || !hasText(row.representation_kind) || !validHash(row.input_sha256) || !validId(row.embedding_space_id) || row.generation < 1n
      || row.vector.length !== this.dimension || row.vector.some(value => !Number.isFinite(Math.fround(value))) || !hasText(row.created_at)) throw new EngineError('InvalidInput', 'vector row is invalid');
  }
  private batch(row: SemanticVectorRow): ArrowTable {
    try { return makeArrowTable([{ ...row, vector: Array.from(row.vector, Math.fround) }], { schema: this.schema }); }
    catch (cause) { throw new EngineError('Arrow', '', { cause }); }
  }
  private async version(): Promise<bigint> {
    try { return toU64(await this.table.version()); }
    catch (cause) { throw new EngineError('LanceDb', '', { cause }); }
  }
  close(): void { this.table.close(); this.database.close(); }
}
function vectorSchema(dimension: number): Schema {
  return new Schema([
    new Field('row_id', new Utf8(), false), new Field('representation_id', new Utf8(), false),
    new Field('subject_kind', new Utf8(), false), new Field('subject_id', new Utf8(), false), new Field('subject_revision', new Int64(), false),
    new Field('representation_kind', new Utf8(), false), new Field('language', new Utf8(), false), new Field('input_sha256', new Utf8(), false),
    new Field('embedding_space_id', new Utf8(), false), new Field('generation', new Int64(), false),
    new Field('vector', new FixedSizeList(dimension, new Field('item', new Float32(), true)), false), new Field('created_at', new Utf8(), false),
  ]);
}
function sameMetadata(left: ReadonlyMap<string, string>, right: ReadonlyMap<string, string>): boolean { return left.size === right.size && [...left].every(([key, value]) => right.get(key) === value); }
function sameField(left: Field, right: Field): boolean {
  if (left.name !== right.name || left.nullable !== right.nullable || left.type.typeId !== right.type.typeId || left.type.toString() !== right.type.toString() || !sameMetadata(left.metadata, right.metadata)) return false;
  if (left.type instanceof FixedSizeList && right.type instanceof FixedSizeList) return left.type.listSize === right.type.listSize && left.type.children.length === right.type.children.length && left.type.children.every((field, index) => !!right.type.children[index] && sameField(field, right.type.children[index]));
  return true;
}
function sameSchema(left: Schema, right: Schema): boolean { return sameMetadata(left.metadata, right.metadata) && left.fields.length === right.fields.length && left.fields.every((field, index) => !!right.fields[index] && sameField(field, right.fields[index])); }
function stringColumn(rows: ArrowTable, name: string) { const column = rows.getChild(name); if (!column || !isArrowType(column.type, 5)) throw new EngineError('IncompatibleSchema'); return column; }
/** LanceDB may return Arrow objects from its bundled dependency copy. Compare
 * the stable Arrow type IDs instead of instanceof, which is realm/package-copy
 * sensitive while the schema contract itself is unchanged. */
function isArrowType(type: {readonly typeId?: number} | undefined, expected: number): boolean { return type?.typeId === expected; }
function validId(value: string): boolean { return /^[A-Za-z0-9_-]{1,160}$/.test(value); }
function validHash(value: string): boolean { return /^[0-9a-f]{64}$/iu.test(value); }
function hasText(value: string): boolean { return /[^\p{White_Space}]/u.test(value); }
function literal(value: string): string { return `'${value.replaceAll("'", "''")}'`; }
