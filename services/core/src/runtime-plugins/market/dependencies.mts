// Required dependencies of a market version. A package this application
// already has satisfies a requirement as it is: an installation never replaces
// or updates installed work. Anything else comes from the market, newest
// compatible version first, and one unmet requirement refuses the whole set.
// The chain runs through installed dependencies too: what they still lack is
// added, so a plugin and everything it needs can start together.
import {RuntimePluginError} from '../index.mts';
import * as install from '../management/install.mts';
import {optionalPluginRequirements, requiredRequirements, requirementLabel, requirementTarget, satisfiesRequirement, type PluginRequirement} from '../requirements.mts';
import type {MarketIndex, MarketVersion} from './archives.mts';

/** A package this application already has: bundled with it or installed. */
export interface LocalPackage {
  readonly packageKey: string;
  readonly version: string;
  readonly manifest: unknown;
}
export type LocalPackages = ReadonlyMap<string, LocalPackage>;
/** The package whose requirements are resolved. A market version has both. */
export interface DependencyRoot {
  readonly id: string;
  readonly manifest: unknown;
}

const nativeSupported = (version: MarketVersion): boolean => install.nativeSupported(version.manifest as Record<string, unknown>);
const offered = (index: MarketIndex, requirement: PluginRequirement): MarketVersion | undefined =>
  index.plugins.find(plugin => plugin.id === requirementTarget(requirement))?.versions.find(version =>
    nativeSupported(version) && satisfiesRequirement(version.manifest, requirement));

/** One market version with its plugin identity, as an installation needs it. */
export interface PlannedDependency {
  readonly id: string;
  readonly version: string;
  readonly sha256: string;
  readonly manifest: unknown;
}
/** The packages an installation must add before `root`, dependencies first.
 * An unmet requirement rejects before anything is placed: a dependency the
 * market does not offer, or an installed one that does not fit the chain. */
export function planMarketDependencies(index: MarketIndex, local: LocalPackages, root: DependencyRoot & {readonly version: string}): readonly PlannedDependency[] {
  const ordered: PlannedDependency[] = [];
  // Every plugin the installation provides, the root included. Meeting it
  // again is a cycle or a repeated declaration, never a second copy.
  const provided = new Map<string, unknown>([[root.id, root.manifest]]);
  const visit = (version: DependencyRoot & {readonly version: string}): void => {
    for (const requirement of requiredRequirements(version.manifest)) {
      const target = requirementTarget(requirement), name = `${target}（${requirementLabel(requirement)}）`;
      const planned = provided.get(target);
      if (planned !== undefined) {
        if (satisfiesRequirement(planned, requirement)) continue;
        throw RuntimePluginError.new('plugin_dependency_incompatible',
          `${version.id} 需要依赖 ${name}，同一次安装提供的 ${target} 不满足该要求。`);
      }
      const present = local.get(target);
      if (present !== undefined) {
        if (!satisfiesRequirement(present.manifest, requirement))
          throw RuntimePluginError.new('plugin_dependency_incompatible',
            `${version.id} 需要依赖 ${name}，本机已有的 ${target} ${present.version} 不满足该要求。`);
        // Installed work stays as it is; what it still requires is part of the chain.
        provided.set(target, present.manifest);
        visit({id: target, version: present.version, manifest: present.manifest});
        continue;
      }
      const candidate = offered(index, requirement);
      if (candidate === undefined) throw RuntimePluginError.new('plugin_dependency_missing',
        `${version.id} 需要依赖 ${name}，插件市场没有提供满足该要求的版本。`);
      provided.set(target, candidate.manifest);
      visit({id: target, version: candidate.version, manifest: candidate.manifest});
      ordered.push({id: target, version: candidate.version, sha256: candidate.sha256, manifest: candidate.manifest});
    }
  };
  visit(root);
  return ordered;
}

/** `install`: absent here, and a market installation adds it first.
 * `unavailable`: required, and the market offers nothing that fits.
 * `absent`: optional, used when present and never added. */
export type MarketDependencyState = 'installed' | 'install' | 'incompatible' | 'unavailable' | 'absent';
export interface MarketDependency {
  readonly id: string;
  readonly requirement: string;
  readonly optional: boolean;
  readonly state: MarketDependencyState;
}
export interface MarketDependencies {
  /** Direct requirements in declaration order: required ones, then optional plugins. */
  readonly dependencies: readonly MarketDependency[];
  /** The exact packages an installation adds before the root, dependencies
   * first; empty when a requirement cannot be met. An installation request
   * repeats them, so the user never receives a build the listing did not show. */
  readonly additions: readonly PlannedDependency[];
  /** Why the root cannot be installed as declared. */
  readonly diagnostic?: {readonly code: string; readonly message: string};
}

/** What a listing shows about one version before the user chooses it. */
export function describeMarketDependencies(index: MarketIndex, local: LocalPackages, root: DependencyRoot & {readonly version: string}): MarketDependencies {
  const state = (target: string, requirement: PluginRequirement, optional: boolean): MarketDependencyState => {
    const present = local.get(target);
    if (present !== undefined) return satisfiesRequirement(present.manifest, requirement) ? 'installed' : 'incompatible';
    if (optional) return 'absent';
    return offered(index, requirement) !== undefined ? 'install' : 'unavailable';
  };
  const dependencies: MarketDependency[] = [
    ...requiredRequirements(root.manifest).map(requirement => ({id: requirementTarget(requirement), requirement: requirementLabel(requirement),
      optional: false, state: state(requirementTarget(requirement), requirement, false)})),
    ...optionalPluginRequirements(root.manifest).map(requirement => ({id: requirement.id, requirement: `API ${requirement.apiVersion}`,
      optional: true, state: state(requirement.id, {kind: 'plugin', ...requirement}, true)})),
  ];
  try {return {dependencies, additions: planMarketDependencies(index, local, root)};}
  catch (cause) {
    if (cause instanceof RuntimePluginError) return {dependencies, additions: [], diagnostic: {code: cause.code, message: cause.message}};
    throw cause;
  }
}
