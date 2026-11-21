// Original note_start.rs:170–208 cfg(test) adapters. Every path uses the same
// Core start_selected_checked body; renderer inputs never select a factory.
import type {AppStore} from '../../../src/storage/app-store.mts';
import type {AgentModelResolver} from '../../../src/agent/model.mts';
import type {AgentSessionService} from '../../../src/agent/service.mts';
import {intoSelected, startSelectedChecked, type StartRequest, type SelectedStartRequest,
  type TransportFactory} from '../../../src/agent/note-start.mts';
export * from '../../../src/agent/note-start.mts';

export function startWithFactory(store:AppStore, sessions:AgentSessionService,
  request:StartRequest, factory:TransportFactory) {
  return startSelectedWithFactory(store, sessions, intoSelected(request), factory);
}
export function startSelectedWithFactory(store:AppStore, sessions:AgentSessionService,
  request:SelectedStartRequest, factory:TransportFactory) {
  return startSelectedChecked(store, sessions, request, null, null, factory);
}
export function startSelectedWithToolsFactory(store:AppStore, models:AgentModelResolver,
  sessions:AgentSessionService, request:SelectedStartRequest, factory:TransportFactory) {
  return startSelectedChecked(store, sessions, request, null, models, factory);
}
