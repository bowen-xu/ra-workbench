/** Original tests/mcp_namespace.rs synthetic Provider has every original trait method. */
import assert from 'node:assert/strict'; import {test} from 'node:test'; import {ToolExecutor, RunError, type ToolOutput} from '@research-assistant/agent-core/runner'; import type {ToolCall, ToolDefinition} from '@research-assistant/agent-core/model'; import type {McpToolProvider} from '../../../../src/agent/mcp-runtime.mts'; import {AgentSessionService} from '../../../../src/agent/service.mts'; import {forSubmissionWithMcp} from '../../../../src/agent/writing-submission/tools.mts'; import {fixture, request, WritingSubmissionService, v4} from './preparation-original-fixture.mts';
class Provider extends ToolExecutor implements McpToolProvider {
  retain():Provider{return new Provider();}
  async [Symbol.asyncDispose]():Promise<void>{/* Stateless synthetic provider owns no process or connection. */}

  definitions(): ToolDefinition[] {return [{namespace: 'mcp__fixture', name: 'research_spawn_subtask', description: 'fixture', parameters: {type: 'object'}}];}
  approvedServers(): Set<string> {return new Set(['fixture']);}
  namespacedView(): McpToolProvider {return this;}
  override resolveQualifiedName(namespace: string | null, name: string) {return namespace === 'mcp__fixture' && name === 'research_spawn_subtask' ? 'Registered' as const : 'NotFound' as const;}
  validate(call: ToolCall): void {if (this.resolveQualifiedName(call.namespace, call.name) !== 'Registered') throw new RunError('ToolNotFound');}
  async authorizeAndExecute(call: ToolCall): Promise<ToolOutput> {this.validate(call); return {content: 'MCP owner', is_error: false};}
}
test('namespaced_mcp_does_not_route_to_same_named_writing_tool', {skip: process.platform === 'win32'}, async t => {const f = await fixture(t, true), prepared = await WritingSubmissionService.fromAppStore(f.store).prepare(f.models, request(f, v4())), sessions = await AgentSessionService.fromAppStore(f.store), tools = await forSubmissionWithMcp(f.store.clone(), prepared.record, sessions, new Provider()), call: ToolCall = {callId: 'call', namespace: 'mcp__fixture', name: 'research_spawn_subtask', arguments: {}, rawArgumentsJson: null}; assert.equal(tools.resolveQualifiedName(call.namespace, call.name), 'Registered'); tools.validate(call); assert.equal((await tools.authorizeAndExecute(structuredClone(call))).content, 'MCP owner'); const foreign = {...call, namespace: 'foreign'}; assert.throws(() => tools.validate(foreign)); await assert.rejects(() => tools.authorizeAndExecute(foreign));});
