import { Config, Tsoa } from '@iffa/tsoa-runtime';
import { minimatch } from 'minimatch';
import * as path from 'path';
import { format } from 'util';
import * as ts from 'typescript';
import { createProgram, forEachChild, isClassDeclaration, type ClassDeclaration, type CompilerOptions, type Program, type TypeChecker } from 'typescript';
import { getDecorators } from '../utils/decoratorUtils';
import { importClassesFromDirectories } from '../utils/importClassesFromDirectories';
import { ControllerGenerator } from './controllerGenerator';
import { GenerateMetadataError } from './exceptions';
import { GenerationCache } from './generationCache';
import { dependsOnClock } from './initializer-value';
import { compilerPath, createOverlayHost, readNativeProject } from './nativeDeclarations';
import { TypeResolver } from './typeResolver';
import { routePath, routeSignature } from '../utils/routePaths';

const NO_INPUTS_FOUND = 18003;
const EMPTY_FILES_LIST = 18002;

export class MetadataGenerator {
  public readonly controllerNodes = new Array<ClassDeclaration>();
  private readonly rootFiles: string[];
  private readonly compilerOptions: CompilerOptions;
  private readonly warnings: string[] = [];
  /** The tsconfig and those it extends. */
  private readonly configFiles: string[] = [];
  private openProgram?: Program;
  /** Null when the native compiler can't read the project. */
  private native?: ReturnType<typeof readNativeProject> | null;
  private referenceTypeMap: Tsoa.ReferenceTypeMap = {};
  private modelDefinitionPosMap: { [name: string]: Array<{ fileName: string; pos: number }> } = {};
  private expressionOrigNameMap: Record<string, string> = {};

  constructor(
    entryFile: string,
    private readonly overrides?: CompilerOptions,
    private readonly ignorePaths?: string[],
    controllers?: string[],
    private readonly rootSecurity: Tsoa.Security[] = [],
    public readonly defaultNumberType: NonNullable<Config['defaultNumberType']> = 'double',
    private readonly tsconfigPath?: string,
    /** Keeps declarations and metadata for the next run. */
    private readonly cache?: GenerationCache,
  ) {
    TypeResolver.clearCache();
    this.compilerOptions = tsconfigPath ? this.resolveCompilerOptionsFromTsconfig(tsconfigPath, overrides) : overrides || {};
    this.rootFiles = controllers ? this.resolveControllerFiles(controllers) : [entryFile];
  }

  private get program(): Program {
    if (!this.openProgram) {
      const native = this.nativeProject;
      this.openProgram = createProgram(this.rootFiles, this.compilerOptions, native && createOverlayHost(native.overlay, this.compilerOptions));
      // Reading decorators needs the parent links that the checker sets.
      this.openProgram.getTypeChecker();
    }
    return this.openProgram;
  }

  private get nativeProject() {
    if (this.native === undefined) {
      this.native = this.readNativeProject() ?? null;
    }
    return this.native ?? undefined;
  }

  private readNativeProject() {
    const settings = [this.compilerOptions, this.overrides, this.rootFiles, this.ignorePaths, this.rootSecurity, this.defaultNumberType];
    return readNativeProject(this.rootFiles, this.compilerOptions, this.overrides, this.tsconfigPath, (project, version) => this.cache?.restore(project, [version, ...settings], this.configFiles));
  }

  public get typeChecker(): TypeChecker {
    return this.program.getTypeChecker();
  }

  /**
   * Reads the provided tsconfig.json and merges its compiler options with any explicit
   * overrides. Explicit overrides take precedence over tsconfig settings.
   */
  static resolveTsconfigPath(entryFile: string | undefined): string | undefined {
    // A config that only lists controllerPathGlobs has no entry file, and its project is the working directory.
    const searchDir = entryFile ? path.dirname(path.resolve(entryFile)) : process.cwd();
    return ts.findConfigFile(searchDir, ts.sys.fileExists.bind(ts.sys), 'tsconfig.json');
  }

  private resolveCompilerOptionsFromTsconfig(tsconfigPath: string, overrides?: CompilerOptions): CompilerOptions {
    const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile.bind(ts.sys));
    if (configFile.error) {
      throw new GenerateMetadataError(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'));
    }
    // tsoa picks its own root files, so it doesn't look for the config's inputs, and a config without any still supplies valid options.
    this.configFiles.push(tsconfigPath);
    const readFile = (fileName: string) => {
      this.configFiles.push(fileName);
      return ts.sys.readFile(fileName);
    };
    const parsed = ts.parseJsonConfigFileContent(configFile.config, { ...ts.sys, readFile, readDirectory: () => [] }, path.dirname(tsconfigPath), undefined, tsconfigPath);
    const errors = parsed.errors.filter(error => error.code !== NO_INPUTS_FOUND && error.code !== EMPTY_FILES_LIST);
    if (errors.length) {
      throw new GenerateMetadataError(`Invalid tsconfig '${tsconfigPath}':\n${errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n')}`);
    }
    return { ...parsed.options, ...(overrides?.paths && { pathsBasePath: process.cwd() }), ...overrides };
  }

  /** Prints a warning, and again on every run that reuses this one's metadata. */
  public Warn(...details: unknown[]) {
    console.warn(...details);
    this.warnings.push(format(...details));
  }

  public Generate(): Tsoa.Metadata {
    const native = this.nativeProject;
    const stored = native && this.cache?.metadata(native.project, native.overlay);
    const metadata = stored ?? this.readMetadata();
    if (native) {
      const { project } = native;
      const filesRead = () => this.program.getSourceFiles().map(file => compilerPath(file.fileName));
      this.cache?.save(project, stored ? undefined : { metadata, warnings: this.warnings, filesRead: filesRead(), reusable: !dependsOnClock(this.typeChecker) });
    }
    return metadata;
  }

  private readMetadata(): Tsoa.Metadata {
    this.extractNodeFromProgramSourceFiles();

    const controllers = this.buildControllers();

    this.checkForDuplicateRoutes(controllers);

    return {
      controllers,
      referenceTypeMap: this.referenceTypeMap,
    };
  }

  private resolveControllerFiles(controllers: string[]): string[] {
    const allGlobFiles = importClassesFromDirectories(controllers, ['.mts', '.ts']);
    if (allGlobFiles.length === 0) {
      throw new GenerateMetadataError(`[${controllers.join(', ')}] globs found 0 controllers.`);
    }

    return allGlobFiles;
  }

  private extractNodeFromProgramSourceFiles() {
    this.program.getSourceFiles().forEach(sf => {
      if (this.ignorePaths && this.ignorePaths.length) {
        for (const path of this.ignorePaths) {
          if (minimatch(sf.fileName, path)) {
            return;
          }
        }
      }

      forEachChild(sf, node => {
        if (isClassDeclaration(node) && getDecorators(node, identifier => identifier.text === 'Route').length) {
          this.controllerNodes.push(node);
        }
      });
    });
  }

  private checkForDuplicateRoutes(controllers: Tsoa.Controller[]) {
    const routes = new Map<string, string>();
    for (const controller of controllers) {
      for (const method of controller.methods) {
        const signature = routeSignature(method.method, routePath(controller.path, method.path));
        const location = `${controller.location}:${method.sourceLine || 1} (${controller.name}.${method.name})`;
        const previous = routes.get(signature);
        if (previous) {
          throw new GenerateMetadataError(`Duplicate route ${signature}:\n  ${previous}\n  ${location}`);
        }
        routes.set(signature, location);
      }
    }
  }

  public TypeChecker() {
    return this.typeChecker;
  }

  /** Whether the file is one of TypeScript's lib files. */
  public isDefaultLibrary(file: ts.SourceFile): boolean {
    return this.program.isSourceFileDefaultLibrary(file);
  }

  public AddReferenceType(referenceType: Tsoa.ReferenceType) {
    if (!referenceType.refName) {
      throw new Error('no reference type name found');
    }
    this.referenceTypeMap[referenceType.refName] = referenceType;
  }

  public GetReferenceType(refName: string) {
    return this.referenceTypeMap[refName];
  }

  public CheckModelUnicity(refName: string, positions: Array<{ fileName: string; pos: number }>) {
    if (!this.modelDefinitionPosMap[refName]) {
      this.modelDefinitionPosMap[refName] = positions;
    } else {
      const origPositions = this.modelDefinitionPosMap[refName];
      if (!(origPositions.length === positions.length && positions.every(pos => origPositions.find(origPos => pos.pos === origPos.pos && pos.fileName === origPos.fileName)))) {
        throw new Error(`Found 2 different model definitions for model ${refName}: orig: ${JSON.stringify(origPositions)}, act: ${JSON.stringify(positions)}`);
      }
    }
  }

  public CheckExpressionUnicity(formattedRefName: string, refName: string) {
    if (!this.expressionOrigNameMap[formattedRefName]) {
      this.expressionOrigNameMap[formattedRefName] = refName;
    } else {
      if (this.expressionOrigNameMap[formattedRefName] !== refName) {
        throw new Error(`Found 2 different type expressions for formatted name "${formattedRefName}": orig: "${this.expressionOrigNameMap[formattedRefName]}", act: "${refName}"`);
      }
    }
  }

  private buildControllers() {
    if (this.controllerNodes.length === 0) {
      throw new Error('no controllers found, check tsoa configuration');
    }
    return this.controllerNodes
      .map(classDeclaration => new ControllerGenerator(classDeclaration, this, this.rootSecurity))
      .filter(generator => generator.IsValid())
      .map(generator => generator.Generate());
  }
}
