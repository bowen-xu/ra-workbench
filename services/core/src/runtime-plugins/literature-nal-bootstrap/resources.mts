// Original nal_bootstrap/resources.rs. SQL bytes stay in the selected accepted package.
import type {DataField} from '@research-assistant/workbench-backend-sdk/data';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
import * as definitions from './resources/definitions.mts';
import * as capture from './capture.mts';
import * as probes from './probes.mts';
import * as metadata from './metadata.mts';
import type {Connection} from '../../storage/connection.mts';
import type {NalLoadResources} from './state-load.mts';
import type {PreparedBootstrapSource} from './capture.mts';
import type {BootstrapProbePreparationV1, BootstrapIdentitiesV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
export const T: DataField = {dataType: 'text', nullable: false}, N: DataField = {dataType: 'text', nullable: true}, I: DataField = {dataType: 'integer', nullable: false};
export interface Resources {
  readonly legacy_header: AcceptedDataResource;
  readonly legacy_collections: AcceptedDataResource;
  readonly legacy_types: AcceptedDataResource;
  readonly legacy_related_used: AcceptedDataResource;
  readonly legacy_relations: AcceptedDataResource;
  readonly legacy_memberships: AcceptedDataResource;
  readonly legacy_assignments: AcceptedDataResource;
  readonly legacy_import_flag: AcceptedDataResource;
  readonly repair_version: AcceptedDataResource;
  readonly repair_records: AcceptedDataResource;
  readonly repair_relation_kind: AcceptedDataResource;
  readonly repair_statement: AcceptedDataResource;
  readonly repair_flag: AcceptedDataResource;
  readonly cleanup_exists: AcceptedDataResource;
  readonly state_revision: AcceptedDataResource;
  readonly state_concepts: AcceptedDataResource;
  readonly state_statements: AcceptedDataResource;
  readonly state_annotations: AcceptedDataResource;
  readonly state_rules: AcceptedDataResource;
  readonly statement_relation_kind: AcceptedDataResource;
  readonly statement_insert: AcceptedDataResource;
  readonly concept_delete: AcceptedDataResource;
  readonly concept_search_delete: AcceptedDataResource;
  readonly concept_name_exists: AcceptedDataResource;
  readonly term_read: AcceptedDataResource;
  readonly term_lookup: AcceptedDataResource;
  readonly term_insert: AcceptedDataResource;
  readonly concept_main: AcceptedDataResource;
  readonly concept_terms: AcceptedDataResource;
  readonly concept_insert: AcceptedDataResource;
  readonly concept_preferred_insert: AcceptedDataResource;
  readonly concept_name_available: AcceptedDataResource;
  readonly research_revision_insert: AcceptedDataResource;
  readonly representation_lookup: AcceptedDataResource;
  readonly representation_insert: AcceptedDataResource;
  readonly semantic_old_jobs_cancel: AcceptedDataResource;
  readonly semantic_old_records_tombstone: AcceptedDataResource;
  readonly embedding_space_insert: AcceptedDataResource;
  readonly generation_next: AcceptedDataResource;
  readonly generation_insert: AcceptedDataResource;
  readonly embedding_job_lookup: AcceptedDataResource;
  readonly embedding_record_insert: AcceptedDataResource;
  readonly embedding_job_insert: AcceptedDataResource;
  readonly generation_active: AcceptedDataResource;
  readonly active_name_keys: AcceptedDataResource;
}
export interface BootstrapResources extends Resources {}
export class BootstrapResources {
  private constructor(resources: Resources) {Object.assign(this, resources);}
  stateResources(): NalLoadResources {return {revision: this.state_revision, concepts: this.state_concepts, statements: this.state_statements, annotations: this.state_annotations, rules: this.state_rules};}
  mutationConceptDelete(): AcceptedDataResource {return this.concept_delete;}
  mutationConceptSearchDelete(): AcceptedDataResource {return this.concept_search_delete;}
  mutationStatementInsert(): AcceptedDataResource {return this.statement_insert;}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<BootstrapResources> {return new BootstrapResources(await definitions.load(new Loader(catalog, package_)));}
  captureSource(db: Connection) {return capture.captureSource(this, db);}
  captureProbesIn(db: Connection, previous: PreparedBootstrapSource, preparation: BootstrapProbePreparationV1, identities: BootstrapIdentitiesV1) {return probes.captureProbesIn(this, db, previous, preparation, identities);}
  readTermIn(db: Connection, id: string) {return metadata.readTermIn(this, db, id);}
  readConceptIn(db: Connection, id: string) {return metadata.readConceptIn(this, db, id);}
  readConceptWith(db: Connection, id: string, preferred: (mappings: readonly (readonly [string,string])[]) => string | Promise<string>) {return metadata.readConceptWith(this, db, id, preferred);}
}
export class Loader {
  constructor(readonly catalog: RuntimePluginCatalog, readonly package_: RuntimePluginPackage) {}
  load(name: string, sha256: string, access: 'read' | 'write', parameters: DataField[], columns: DataField[]) {return AcceptedDataResource.load(this.catalog, this.package_, 'literature_library', `data/nal-bootstrap-${name}.v1.sql`, {id: `literature.nal-bootstrap.${name}`, version: 1, sha256, access, parameters, columns});}
}
