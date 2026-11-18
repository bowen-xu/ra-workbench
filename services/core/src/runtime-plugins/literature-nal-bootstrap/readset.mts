// Original nal_bootstrap/readset.rs. Future failures replay only at their original reachable phase.
import {isDeepStrictEqual as equal} from 'node:util';
import type {DataCall, DataRows, DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {BootstrapPhaseV1, ConfiguredEmbeddingV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import {readOnConnection, type ColumnCodec, type RowPolicy} from '../../data-interface/plugin-resources.mts';
import type {Connection} from '../../storage/connection.mts';
import {configuredSpaceIn} from '../../ai/embedding-settings.mts';
import type {AcceptedDataResource} from '../data.mts';
import {SafeDatabaseError} from '../native/safe-database-error.mts';
import {CaptureError} from './error.mts';
import {call} from './rows.mts';
type Result<T> = {Ok: T} | {Err: CaptureError};
async function result<T>(f: () => Promise<T>): Promise<Result<T>> {try {return {Ok: await f()};} catch (cause) {if (!(cause instanceof CaptureError)) throw cause; return {Err: cause};}}
class Observation {
  logicalFailure: CaptureError | null = null;
  constructor(readonly phase: BootstrapPhaseV1, readonly resource: AcceptedDataResource, readonly call: DataCall, readonly policy: RowPolicy, readonly codecs: readonly ColumnCodec[], readonly result: Result<DataRows>) {}
  current(db: Connection): Promise<Result<DataRows>> {return result(async () => {try {return await readOnConnection(db, this.resource, this.call, this.policy, this.codecs);} catch (cause) {throw new CaptureError('data', cause);}});}
  sameBinding(other: Observation): boolean {return this.phase === other.phase && sameResource(this.resource, other.resource) && equal(this.call, other.call);}
  failure(): CaptureError | null {return 'Err' in this.result ? this.result.Err : this.logicalFailure;}
  async replayFailure(db: Connection): Promise<never> {const current = await this.current(db); compare(this.result, current); if ('Err' in current) throw current.Err; if (this.logicalFailure !== null) throw this.logicalFailure; throw CaptureError.changed(null);}
}
function sameResource(left: AcceptedDataResource, right: AcceptedDataResource): boolean {return left.packageKey() === right.packageKey() && left.ownerId() === right.ownerId() && left.grant().id === right.grant().id && left.grant().version === right.grant().version && left.grant().sha256 === right.grant().sha256;}
function compare<T>(previous: Result<T>, current: Result<T>): void {if ('Ok' in previous && 'Ok' in current && equal(previous.Ok, current.Ok)) return; if ('Err' in previous && 'Err' in current && previous.Err.sameFailure(current.Err)) return; throw CaptureError.changed('Err' in current ? current.Err : null);}
export class ReadSet {
  private readonly observations: Observation[] = [];
  // undefined is no observation; Ok(null) is an observed absence.
  private configuredObservation: Result<ConfiguredEmbeddingV1 | null> | undefined;
  async observe(db: Connection, phase: BootstrapPhaseV1, resource: AcceptedDataResource, arguments_: readonly DataValue[], policy: RowPolicy, codecs: readonly ColumnCodec[]): Promise<DataRows> {
    const call_ = call(resource, arguments_), captured = await result(async () => {try {return await readOnConnection(db, resource, call_, policy, codecs);} catch (cause) {throw new CaptureError('data', cause);}});
    this.observations.push(new Observation(phase, resource, call_, policy, [...codecs], captured)); if ('Err' in captured) throw captured.Err; return captured.Ok;
  }
  failLast(error: CaptureError): void {const last = this.observations.at(-1); if (last !== undefined) last.logicalFailure = error;}
  async configured(db: Connection): Promise<ConfiguredEmbeddingV1 | null> {const captured = await result(() => configured(db)); this.configuredObservation = captured; if ('Err' in captured) throw captured.Err; return captured.Ok;}
  sameCapture(other: ReadSet): void {
    if (this.observations.length !== other.observations.length) throw CaptureError.changed(null);
    for (let i = 0; i < this.observations.length; i++) {const left = this.observations[i]!, right = other.observations[i]!; if (!left.sameBinding(right)) throw CaptureError.changed(null); compare(left.result, right.result); if (left.logicalFailure === null && right.logicalFailure === null) continue; if (left.logicalFailure !== null && right.logicalFailure !== null && left.logicalFailure.sameFailure(right.logicalFailure)) continue; throw CaptureError.changed(right.logicalFailure);}
    const left = this.configuredObservation, right = other.configuredObservation; if (left === undefined && right === undefined) return; if (left !== undefined && right !== undefined) {compare(left, right); return;} throw CaptureError.changed(null);
  }
  async recheckIn(db: Connection): Promise<void> {for (const observation of this.observations) {if (observation.failure() !== null) continue; compare(observation.result, await observation.current(db));} if (this.configuredObservation !== undefined && 'Ok' in this.configuredObservation) compare(this.configuredObservation, await result(() => configured(db)));}
  async requirePhaseIn(db: Connection, phase: BootstrapPhaseV1): Promise<void> {
    const previous = this.configuredObservation; if (phase === 'embeddingSettings' && previous !== undefined && 'Err' in previous) {const current = await result(() => configured(db)); compare(previous, current); if ('Err' in current) throw current.Err; return;}
    const observation = this.observations.find(item => item.phase === phase && item.failure() !== null); if (observation !== undefined) await observation.replayFailure(db);
  }
  async requireProbeIn(db: Connection, phase: BootstrapPhaseV1, resource: AcceptedDataResource, arguments_: readonly DataValue[]): Promise<void> {const observation = this.observations.find(item => item.phase === phase && sameResource(item.resource, resource) && equal(item.call.arguments, arguments_)); if (observation !== undefined && observation.failure() !== null) await observation.replayFailure(db);}
  checkSourceRows(phase: BootstrapPhaseV1, resource: AcceptedDataResource, arguments_: readonly DataValue[], actual: DataRows): void {const observation = this.observations.find(item => item.phase === phase && sameResource(item.resource, resource) && equal(item.call.arguments, arguments_)); if (observation === undefined) throw CaptureError.changed(null); const failure = observation.failure(); if (failure !== null) throw CaptureError.changed(failure); if ('Ok' in observation.result && equal(observation.result.Ok, actual)) return; throw CaptureError.changed(null);}
}
async function configured(db: Connection): Promise<ConfiguredEmbeddingV1 | null> {try {const value = await configuredSpaceIn(db); return value === null ? null : {region: value.region, modelId: value.modelId};} catch (cause) {throw new CaptureError('owner', SafeDatabaseError.sql('embedding_settings', cause));}}
