// Pure original context_session/sources.rs contracts; sole Resource/Part/Access Serde producer.
import {defineSerde, type Shape, type Field, type Serde} from '@research-assistant/workbench-backend-sdk/serde';
export type Access = 'readOnly' | 'readWrite';
type Group = {resourceId: string; parts: Part[]; newMemberAccess: Access | null; groupAccess: Access | null};
export type Resource = ({kind: 'paperGroup' | 'manuscript' | 'noteGroup'} & Group)
  | {kind: 'paperNotes'; resourceId: string; excludedNoteIds: string[]}
  | {kind: 'paperMetadata' | 'paperPortrait'; resourceId: string}
  | {kind: 'structuredObject' | 'templateCatalog'; resourceId: string; access: Access | null}
  | {kind: 'paper'; resourceId: string; attachmentId: string | null; pageIndex: number | null}
  | {kind: 'note'; resourceId: string}
  | {kind: 'manuscriptFile'; resourceId: string; path: string};
export interface Part {resource: Resource; label: string; selected: boolean; access: Access}
export interface Selection {resource: Resource; label: string}
export const AccessSerde = defineSerde<Access>({kind: 'enum', variants: ['readOnly', 'readWrite'].map(name => ({name, shape: {kind: 'unit'}, unit: true}))});
const string: Shape = {kind: 'string'}, uuid: Shape = {kind: 'uuid'}, option = (item: Shape): Shape => ({kind: 'option', item}), structure = (fields: Record<string, Field>): Shape => ({kind: 'struct', denyUnknown: true, fields}), optional = (item: Shape) => ({shape: option(item), default: null, skipNone: true});
const group = (): Shape => structure({resourceId: {shape: string}, parts: {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PartSerde.shape}}}, newMemberAccess: optional(AccessSerde.shape), groupAccess: optional(AccessSerde.shape)});
export const ResourceSerde: Serde<Resource> = defineSerde<Resource>({kind: 'enum', tag: 'kind', denyUnknown: true, variants: [
  ...['paperGroup', 'manuscript', 'noteGroup'].map(name => ({name, shape: group()})),
  {name: 'paperNotes', shape: structure({resourceId: {shape: string}, excludedNoteIds: {shape: {kind: 'array', item: string}}})},
  ...['paperMetadata', 'paperPortrait'].map(name => ({name, shape: structure({resourceId: {shape: string}})})),
  ...['structuredObject', 'templateCatalog'].map(name => ({name, shape: structure({resourceId: {shape: string}, access: optional(AccessSerde.shape)} )})),
  {name: 'paper', shape: structure({resourceId: {shape: string}, attachmentId: optional(string), pageIndex: optional({kind: 'u32'})})},
  {name: 'note', shape: structure({resourceId: {shape: uuid}})}, {name: 'manuscriptFile', shape: structure({resourceId: {shape: uuid}, path: {shape: string}})}
]});
export const PartSerde: Serde<Part> = defineSerde<Part>(structure({resource: {shape: {kind: 'ref', resolve: () => ResourceSerde.shape}}, label: {shape: string}, selected: {shape: {kind: 'bool'}}, access: {shape: AccessSerde.shape}}));
export const SelectionSerde = defineSerde<Selection>(structure({resource: {shape: ResourceSerde.shape}, label: {shape: string}}));
