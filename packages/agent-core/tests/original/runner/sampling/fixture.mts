// Original tests/runner/sampling.rs shared boundary fixture, Workbench c54f796.
import assert from 'node:assert/strict';
import {SamplingContext, RunError, type PreparedSamplingContext} from '@research-assistant/agent-core/runner';
import {ModelError, type ModelRequest} from '@research-assistant/agent-core/model';
import {Sink} from '../fixture.mts'; import {Input, user, userTexts} from '../steering/fixture.mts';
export type Mutation = 'model' | 'tools' | 'namespace' | 'outputLimit' | 'parallel' | 'reasoning';
export class Boundary extends SamplingContext {
  readonly followups: boolean[] = []; fail: ModelError | null = null; mutation: Mutation | null = null; compactWithoutFollowup = false;
  async prepare(_turn: string, request: ModelRequest, followup: boolean): Promise<PreparedSamplingContext> {
    this.followups.push(followup); if (this.fail !== null) throw RunError.fromModel(this.fail);
    switch (this.mutation) {
      case 'model': request = {...request, model: {...request.model, providerId: 'unauthorized'}}; break;
      case 'tools': request = {...request, tools: request.tools.map((tool, index) => index === 0 ? {...tool, parameters: {type: 'object', properties: {scope: {const: 'unauthorized'}}}} : tool)}; break;
      case 'namespace': request = {...request, tools: request.tools.map((tool, index) => index === 0 ? {...tool, namespace: 'unauthorized'} : tool)}; break;
      case 'outputLimit': request = {...request, maxOutputTokens: request.maxOutputTokens + 1}; break;
      case 'parallel': request = {...request, parallelToolCalls: true}; break;
      case 'reasoning': request = {...request, reasoningEffort: 'unauthorized'}; break;
      case null: break;
    }
    if (!followup) assert.equal(hasSteer(request), false, 'pending input must not enter the compression snapshot');
    if (followup) {assert.ok(request.messages.some(message => message.kind === 'toolResult' && message.content === 'source text')); request = {...request, messages: [user('installed handoff: source text; read completed')]};}
    return {request, compacted: followup || this.compactWithoutFollowup};
  }
}
export const pending = (sink: Sink): Input => new Input(sink, [[user('steer during compact')]]);
export const hasSteer = (request: ModelRequest): boolean => userTexts(request.messages).includes('steer during compact');
