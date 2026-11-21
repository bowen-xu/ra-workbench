import {existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {dirname, extname, join} from 'node:path';
import {API, type Project, type Snapshot} from 'typescript/unstable/sync';
import * as ts from 'typescript/unstable/ast';

export interface ModuleRequest {
  readonly containingFile: string;
  readonly specifier: string;
}
export interface ResolvedModule {
  readonly fileName: string;
  readonly isExternalLibraryImport: boolean;
  readonly packageJsonDirectory: string;
}

/** Own the actual compiler process and snapshots; virtual files never change sources. */
export class InspectionProgram {
  private readonly virtualFiles = new Map<string, string>();
  private readonly virtualDirectories = new Set<string>();
  private readonly api: API;
  private readonly configFile: string;
  private readonly configuration: Record<string, unknown>;
  private readonly fileNames: string[];
  private snapshot: Snapshot | undefined;
  private currentProject: Project | undefined;

  constructor(root: string, files: readonly string[], inheritedConfig?: string) {
    this.fileNames = [...files];
    this.configFile = join(inheritedConfig === undefined ? root : dirname(inheritedConfig),
      '.workbench-inspection-' + randomUUID() + '.json');
    this.api = new API({cwd: root, fs: {
      readFile: file => this.virtualFiles.get(file),
      fileExists: file => this.virtualFiles.has(file) ? true : undefined,
      directoryExists: directory => this.virtualDirectories.has(directory) ? true : undefined,
    }});
    try {
      const inherited = inheritedConfig !== undefined && existsSync(inheritedConfig)
        ? this.api.parseConfigFile(inheritedConfig).options : {};
      this.configuration = {
        ...(inheritedConfig !== undefined && existsSync(inheritedConfig) ? {extends: inheritedConfig} : {}),
        compilerOptions: {
          ...(inherited.moduleResolution === undefined ? {moduleResolution: 'Bundler'} : {}),
          ...(inherited.module === undefined ? {module: 'ESNext'} : {}),
          allowJs: true, checkJs: false, noEmit: true,
        },
        files: this.fileNames, include: [], exclude: [],
      };
      this.writeVirtual(this.configFile, JSON.stringify(this.configuration));
      this.snapshot = this.api.updateSnapshot({openProjects: [this.configFile]});
      this.currentProject = this.snapshot.getProject(this.configFile);
      if (this.currentProject === undefined) throw new Error('Compiler did not open inspection project: ' + this.configFile);
    } catch (error) {
      this.snapshot?.dispose();
      this.api.close();
      throw error;
    }
  }

  private writeVirtual(file: string, content: string): void {
    this.virtualFiles.set(file, content);
    for (let directory = dirname(file); !this.virtualDirectories.has(directory); directory = dirname(directory)) {
      this.virtualDirectories.add(directory);
      if (dirname(directory) === directory) break;
    }
  }

  get project(): Project {
    if (this.currentProject === undefined) throw new Error('Compiler inspection project is closed');
    return this.currentProject;
  }

  sourceFile(file: string): ts.SourceFile {
    const source = this.project.program.getSourceFile(file);
    if (source === undefined) throw new Error('Compiler did not parse inspection source: ' + file);
    return source;
  }

  /** Resolve every literal through the same compiler configuration and real checker.
   * Same-directory, same-extension imports also cover require/mocks/URL sites for
   * which the checker does not attach a module symbol to the original expression.
   */
  resolveModules(requests: readonly ModuleRequest[]): ReadonlyMap<ModuleRequest, ResolvedModule> {
    const probes = new Map<string, {file: string; names: string[]}>();
    for (const request of requests) {
      let probe = probes.get(request.containingFile);
      if (probe === undefined) {
        const extension = extname(request.containingFile);
        probe = {file: join(dirname(request.containingFile), '.workbench-module-' + randomUUID()
          + (extension === '.css' ? '.ts' : extension)), names: []};
        probes.set(request.containingFile, probe);
      }
      if (!probe.names.includes(request.specifier)) probe.names.push(request.specifier);
    }
    if (probes.size === 0) return new Map();
    for (const probe of probes.values()) this.writeVirtual(probe.file,
      probe.names.map(specifier => 'import ' + JSON.stringify(specifier) + ';').join('\n'));
    this.fileNames.push(...[...probes.values()].map(probe => probe.file));
    this.writeVirtual(this.configFile, JSON.stringify(this.configuration));
    const previous = this.snapshot;
    this.snapshot = this.api.updateSnapshot({fileChanges: {
      changed: [this.configFile], created: [...probes.values()].map(probe => probe.file),
    }});
    this.currentProject = this.snapshot.getProject(this.configFile);
    previous?.dispose();
    const resolved = new Map<string, ResolvedModule>();
    for (const [containingFile, probe] of probes) {
      for (const statement of this.sourceFile(probe.file).statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteralLikeNode(statement.moduleSpecifier)) continue;
        const symbol = this.project.checker.getSymbolAtLocation(statement.moduleSpecifier);
        for (const declaration of symbol?.declarations ?? []) {
          const node = declaration.resolve(this.project);
          if (node === undefined || !ts.isSourceFile(node)) continue;
          const metadata = this.project.program.getSourceFileMetadata(node.fileName);
          resolved.set(JSON.stringify([containingFile, statement.moduleSpecifier.text]), {
            fileName: node.fileName,
            isExternalLibraryImport: this.project.program.isSourceFileFromExternalLibrary(node),
            packageJsonDirectory: metadata?.packageJsonDirectory ?? '',
          });
          break;
        }
      }
    }
    const result = new Map<ModuleRequest, ResolvedModule>();
    for (const request of requests) {
      const value = resolved.get(JSON.stringify([request.containingFile, request.specifier]));
      if (value !== undefined) result.set(request, value);
    }
    return result;
  }

  close(): void {
    this.currentProject = undefined;
    this.snapshot?.dispose();
    this.snapshot = undefined;
    this.api.close();
  }
}
