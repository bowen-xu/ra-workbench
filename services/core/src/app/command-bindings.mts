// Original lib.rs command registration: preserve global source order, including original platform guards.
import {runtimePluginManagementCommands} from './commands/runtime-plugins.mts';
import {agentCommands} from './commands/agent.mts';
import {applicationCommands} from './commands/application.mts';
export const originalCommandBindings = [...runtimePluginManagementCommands, ...agentCommands, ...applicationCommands].sort((a,b) => a.order-b.order);
export function activeCommandBindings(platform: NodeJS.Platform) {return originalCommandBindings.filter(binding => binding.guard === null || binding.guard === 'unix' && platform !== 'win32');}
