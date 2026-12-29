import { hash } from 'node:crypto';
import { createRequire, isBuiltin } from 'node:module';
import * as path from 'node:path';
import * as ts from 'typescript';

/** The part of the tsrs programmatic API this uses. It mirrors `typescript/sync` from TypeScript 7.1. */
interface NativeCompiler {
  API: new (options: { cwd: string }) => {
    parseConfigFile(file: string): { options: Record<string, unknown> };
    createProgram(rootFiles: readonly string[], options: Record<string, unknown>): NativeProgram;
    close(): void;
  };
}

interface NativeProgram {
  getSourceFileNames(): readonly string[];
  getDeclarationEmit(files: readonly string[]): {
    outputFiles: ReadonlyMap<string, { text?: string; sourceFileName?: string }>;
    diagnostics: ReadonlyArray<{ fileName?: string }>;
  };
}

type TextEdit = { start: number; end: number; text: string };

const require = createRequire(import.meta.url);

const loadNativeCompiler = (): NativeCompiler | undefined => {
  try {
    return require('tsrs/sync') as NativeCompiler;
  } catch {
    return undefined;
  }
};

/** Compilers name files absolute and with forward slashes on every platform. */
export const compilerPath = (fileName: string) => path.resolve(fileName).split(path.sep).join('/');

export const isOverlayable = (fileName: string) => !fileName.includes('/node_modules/') && !fileName.endsWith('.d.ts') && /\.[cm]?tsx?$/.test(fileName);

/** Any of the project's own files that can import another, which includes declaration files and JavaScript. */
export const isOwnModule = (fileName: string) => !fileName.includes('/node_modules/') && /\.[cm]?[jt]sx?$/.test(fileName);

/** Stands for an import that can't be followed. Every file that has one depends on whatever changed. */
export const UNKNOWN_FILE = '';

/** tsoa reads decorators and class property initializers from the source, and declarations drop both. */
const needsSource = (text: string) => /^\s*@\w/m.test(text) || /^\s*(export\s+)?(default\s+)?(abstract\s+)?class\s/m.test(text) || /(\breturn|[=>(,:{;])\s*(abstract\s+)?class[\s{]/.test(text);

/** Declarations write a constant that holds a class, such as a mixin's result, as a constructor type. That drops the class's initializers too. */
const holdsClass = (declarations: string) => /\bconst \w+: (abstract )?(new \(|\{\s*new \()/.test(declarations);

const parse = (fileName: string, text: string) => ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);

/** Declarations drop the JSDoc on an initializer's object keys, such as a zod schema's, and tsoa reads it as the description. */
const documentsInitializerKeys = (sourceFile: ts.SourceFile) => {
  if (!sourceFile.text.includes('/**')) {
    return false;
  }
  const documented = (node: ts.Node): boolean => (ts.isPropertyAssignment(node) && ts.getJSDocCommentsAndTags(node).length > 0) || (ts.forEachChild(node, documented) ?? false);
  return sourceFile.statements
    .filter(ts.isVariableStatement)
    .some(statement => statement.declarationList.declarations.some(declaration => declaration.initializer !== undefined && documented(declaration.initializer)));
};

/** Stands for a line break that is only there to keep line numbers, which tsoa records in its metadata and error messages. */
const FILLER = '\0';
const blankLines = (text: string) => text.replace(/[^\n]/g, '').replaceAll('\n', FILLER);
const withLineBreaks = (text: string) => text.replaceAll(FILLER, '\n');

const decoratorName = (decorator: ts.Decorator) => (ts.isCallExpression(decorator.expression) ? decorator.expression.expression.getText() : decorator.expression.getText());

const applyEdits = (text: string, edits: readonly TextEdit[]) =>
  [...edits].sort((a, b) => b.start - a.start).reduce((result, edit) => result.slice(0, edit.start) + edit.text + result.slice(edit.end), text);

const importedNames = (statement: ts.ImportDeclaration) => {
  const clause = statement.importClause;
  const bindings = clause?.namedBindings;
  const named = bindings && ts.isNamedImports(bindings) ? bindings.elements.map(element => element.name.text) : bindings ? [bindings.name.text] : [];
  return clause?.name ? [clause.name.text, ...named] : named;
};

const identifiersIn = (node: ts.Node, into = new Set<string>()) => {
  if (ts.isIdentifier(node)) {
    into.add(node.text);
  }
  ts.forEachChild(node, child => void identifiersIn(child, into));
  return into;
};

/**
 * Declaration emit writes a type the file doesn't import as `import("./x").Foo`, and tsoa's resolver
 * reads a written annotation by name. This names those types through imports, and returns undefined
 * when a name is taken or isn't a plain export.
 */
function nameImportTypes(type: ts.TypeNode, declarationFile: ts.SourceFile, taken: Set<string>, imports: Map<string, string>): string | undefined {
  const edits: TextEdit[] = [];
  let representable = true;
  const visit = (node: ts.Node) => {
    if (ts.isImportTypeNode(node)) {
      const name = node.qualifier && ts.isIdentifier(node.qualifier) ? node.qualifier.text : undefined;
      const specifier = ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal) ? node.argument.literal.text : undefined;
      if (!name || !specifier || node.isTypeOf || name === 'default' || (taken.has(name) && imports.get(name) !== specifier)) {
        representable = false;
        return;
      }
      imports.set(name, specifier);
      edits.push({ start: node.getStart(declarationFile), end: node.qualifier!.end, text: name });
    }
    ts.forEachChild(node, visit);
  };
  visit(type);
  return representable
    ? applyEdits(declarationFile.text, edits).slice(type.getStart(declarationFile), type.end - edits.reduce((removed, edit) => removed + (edit.end - edit.start - edit.text.length), 0))
    : undefined;
}

/**
 * Rewrites a file with classes so the checker never needs their method bodies, or the modules only
 * those bodies import. Inferred return types come from the declarations. Middleware arguments go
 * too, because generation doesn't read them. Returns undefined when a method needs a type the
 * declarations don't have. `outline` is the text without the line breaks that stand in for removed code.
 */
export function stubMethodBodies(sourceFile: ts.SourceFile, declarations: string): { text: string; outline: string } | undefined {
  const { fileName, text: source } = sourceFile;
  if (source.includes(FILLER)) {
    return undefined;
  }
  const declarationFile = parse(`${fileName}.d.ts`, declarations);
  const edits: TextEdit[] = [];
  const taken = identifiersIn(sourceFile);
  const typeImports = new Map<string, string>();

  const visitDecorators = (node: ts.HasDecorators) => {
    for (const decorator of ts.getDecorators(node) ?? []) {
      if (decoratorName(decorator) === 'Middlewares' && ts.isCallExpression(decorator.expression)) {
        const { expression } = decorator;
        edits.push({ start: expression.expression.end, end: expression.end, text: `(${blankLines(source.slice(expression.expression.end, expression.end))})` });
      }
    }
  };

  for (const statement of sourceFile.statements) {
    if (!ts.isClassDeclaration(statement)) {
      continue;
    }
    visitDecorators(statement);

    const declaredClass = declarationFile.statements.find((candidate): candidate is ts.ClassDeclaration => ts.isClassDeclaration(candidate) && candidate.name?.text === statement.name?.text);

    for (const member of statement.members) {
      if (!ts.isMethodDeclaration(member) || !member.body) {
        continue;
      }
      visitDecorators(member);

      if (!member.type) {
        const isPrivate = ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Private;
        const declared = declaredClass?.members.find((candidate): candidate is ts.MethodDeclaration => ts.isMethodDeclaration(candidate) && candidate.name.getText() === member.name.getText());
        if (!declared?.type && !isPrivate) {
          return undefined;
        }
        if (declared?.type) {
          const type = nameImportTypes(declared.type, declarationFile, taken, typeImports);
          if (type === undefined) {
            return undefined;
          }
          edits.push({ start: member.body.pos, end: member.body.pos, text: `: ${type.replace(/\s*\n\s*/g, ' ')}` });
        }
      }

      edits.push({ start: member.body.getStart(sourceFile), end: member.body.end, text: `{${blankLines(member.body.getText(sourceFile))}}` });
    }
  }

  const typeImportLines = [...typeImports].map(([name, specifier]) => `import type { ${name} } from ${JSON.stringify(specifier)}; `).join('');
  const stubbed = typeImportLines + applyEdits(source, edits);
  const stubbedFile = parse(fileName, withLineBreaks(stubbed));
  const used = new Set<string>();
  stubbedFile.statements.filter(statement => !ts.isImportDeclaration(statement)).forEach(statement => identifiersIn(statement, used));
  const unusedImports = stubbedFile.statements.filter(ts.isImportDeclaration).filter(statement => statement.importClause && !importedNames(statement).some(name => used.has(name)));

  const result = applyEdits(
    stubbed,
    unusedImports.map(statement => ({ start: statement.getStart(stubbedFile), end: statement.end, text: blankLines(statement.getText(stubbedFile)) })),
  );
  return { text: withLineBreaks(result), outline: result.replaceAll(FILLER, '') };
}

/** Imports whose values a file's decorators or parameter defaults read. tsoa evaluates those, and declarations drop the values. */
function constantImports(sourceFile: ts.SourceFile) {
  const read = new Set<string>();
  const visit = (node: ts.Node) => {
    if (ts.isDecorator(node) && decoratorName(node) !== 'Middlewares') {
      identifiersIn(node.expression, read);
    } else if ((ts.isParameter(node) || ts.isPropertyDeclaration(node)) && node.initializer) {
      identifiersIn(node.initializer, read);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return importsOf(sourceFile, read);
}

/** Imports a constant's own value reads, for a constant tsoa evaluates. */
function constantValueImports(sourceFile: ts.SourceFile) {
  const read = new Set<string>();
  for (const statement of sourceFile.statements.filter(ts.isVariableStatement)) {
    statement.declarationList.declarations.forEach(declaration => declaration.initializer && identifiersIn(declaration.initializer, read));
  }
  return importsOf(sourceFile, read);
}

/** The line of every method with decorators, by class and method name. */
function methodLines(sourceFile: ts.SourceFile) {
  const lines = new Map<string, number>();
  for (const statement of sourceFile.statements.filter(ts.isClassDeclaration)) {
    for (const member of statement.members.filter(ts.isMethodDeclaration).filter(method => ts.getDecorators(method))) {
      lines.set(`${statement.name?.text}.${member.name.getText()}`, sourceFile.getLineAndCharacterOfPosition(member.getStart()).line + 1);
    }
  }
  return lines;
}

function importsOf(sourceFile: ts.SourceFile, read: ReadonlySet<string>) {
  return sourceFile.statements
    .filter(ts.isImportDeclaration)
    .filter(statement => importedNames(statement).some(name => read.has(name)))
    .flatMap(statement => (ts.isStringLiteral(statement.moduleSpecifier) ? [statement.moduleSpecifier.text] : []));
}

/** What generation needs to know about a project file. It follows from the file's text, its declarations and how its imports resolve. */
export interface FileRecord {
  /** Hash of the source. */
  hash: string;
  /** The project's files that the source imports, and `UNKNOWN_FILE` when it has an import that can't be followed. */
  imports?: string[];
  source?: {
    usesSource: boolean;
    documentsKeys: boolean;
    /** Files whose constants its decorators and parameter defaults read. */
    constants: string[];
    /** Files that its own constants read. */
    values: string[];
    methodLines: ReadonlyMap<string, number>;
  };
  declared?: {
    /** The emit couldn't name a type. */
    failed: boolean;
    /** Changes when another file could infer something else from this one. */
    signature: string;
    /** Files that the declarations import, or the source when the declarations failed. */
    imports: string[];
    /** The text to serve in place of the source, the files it imports, and hashes of it with and without line numbers. */
    served?: { text: string; hash: string; outline: string; imports: string[] };
  };
}

/** The project files the checker reads, and what to serve in place of their source. */
export type Overlay = Map<string, NonNullable<FileRecord['declared']>['served']>;

export const hashText = (text: string | NodeJS.ArrayBufferView) => hash('sha256', text, 'base64url');

/** Declarations leave out the types of private members, and those can decide whether two instances of a generic class match. */
const hidesTypes = (declarations: string) => /\bclass\s+\w+\s*</.test(declarations) && /^\s*(private|#private)\b/m.test(declarations);

/** A project's files and their declarations, read and emitted when something asks for them. */
export class NativeProject {
  private readonly known: ReadonlySet<string>;
  private readonly resolutions: ts.ModuleResolutionCache;
  /** Parsed files whose declarations haven't been read yet. */
  private readonly sourceFiles = new Map<string, ts.SourceFile>();

  constructor(
    private readonly program: NativeProgram,
    private readonly options: ts.CompilerOptions,
    readonly fileNames: readonly string[] = program.getSourceFileNames(),
    readonly records = new Map<string, FileRecord>(),
  ) {
    this.known = new Set(fileNames);
    this.resolutions = ts.createModuleResolutionCache(process.cwd(), fileName => fileName, options);
  }

  has(fileName: string) {
    return this.known.has(fileName);
  }

  record(fileName: string): FileRecord {
    let record = this.records.get(fileName);
    if (!record) {
      record = { hash: '' };
      this.records.set(fileName, record);
    }
    return record;
  }

  importsOf(fileName: string) {
    return (this.record(fileName).imports ??= this.resolveImports(ts.sys.readFile(fileName) ?? '', fileName));
  }

  sourceOf(fileName: string) {
    return (this.record(fileName).source ??= this.describeSource(this.parse(fileName)));
  }

  /** Emits the declarations of the files that have none yet, in one call. */
  declare(fileNames: readonly string[]) {
    const missing = fileNames.filter(fileName => !this.record(fileName).declared);
    if (missing.length === 0) {
      return;
    }
    const output = this.program.getDeclarationEmit(missing);
    // A declaration diagnostic means the emit replaced a type it couldn't name with `any`.
    const failed = new Set(output.diagnostics.map(diagnostic => diagnostic.fileName));
    const declarations = new Map([...output.outputFiles.values()].map(file => [file.sourceFileName, file.text]));
    for (const fileName of missing) {
      const parsed = this.parse(fileName);
      const { usesSource } = this.sourceOf(fileName);
      this.sourceFiles.delete(fileName);
      const declared = failed.has(fileName) ? undefined : declarations.get(fileName);
      if (declared === undefined) {
        this.record(fileName).declared = { failed: failed.has(fileName), signature: hashText(parsed.text), imports: this.importsOf(fileName) };
        continue;
      }
      const imports = this.resolveImports(declared, fileName);
      const plain = holdsClass(declared) ? undefined : { text: declared, outline: declared };
      const stubbed = usesSource ? stubMethodBodies(parsed, declared) : plain;
      this.record(fileName).declared = {
        failed: false,
        signature: hashText(hidesTypes(declared) ? declared + parsed.text : declared),
        imports,
        ...(stubbed && {
          served: { text: stubbed.text, hash: hashText(stubbed.text), outline: hashText(stubbed.outline), imports: usesSource ? this.resolveImports(stubbed.text, fileName) : imports },
        }),
      };
    }
  }

  private parse(fileName: string) {
    const sourceFile = this.sourceFiles.get(fileName) ?? parse(fileName, ts.sys.readFile(fileName) ?? '');
    this.sourceFiles.set(fileName, sourceFile);
    return sourceFile;
  }

  private describeSource(parsed: ts.SourceFile) {
    const usesSource = needsSource(parsed.text);
    const resolve = (specifiers: string[]) => this.resolve(specifiers, parsed.fileName).filter(isOverlayable);
    return {
      usesSource,
      documentsKeys: documentsInitializerKeys(parsed),
      constants: usesSource ? resolve(constantImports(parsed)) : [],
      values: resolve(constantValueImports(parsed)),
      methodLines: usesSource ? methodLines(parsed) : new Map<string, number>(),
    };
  }

  private resolveImports(text: string, fileName: string) {
    return this.resolve(
      ts.preProcessFile(text, true, true).importedFiles.map(imported => imported.fileName),
      fileName,
    );
  }

  private resolve(specifiers: readonly string[], from: string) {
    const resolved = new Set<string>();
    for (const specifier of specifiers) {
      const fileName = ts.resolveModuleName(specifier, from, this.options, ts.sys, this.resolutions).resolvedModule?.resolvedFileName;
      if (fileName ? isOverlayable(fileName) && !this.has(fileName) : !isBuiltin(specifier)) {
        resolved.add(UNKNOWN_FILE);
      } else if (fileName && isOwnModule(fileName)) {
        resolved.add(fileName);
      }
    }
    return [...resolved];
  }
}

/**
 * Walks the project from the root files through the imports the checker will see, asking tsrs for
 * declarations one layer at a time. Files only their implementations reach are never emitted or
 * read. Returns the files the checker will read, with what to serve in place of their source.
 */
export function collectOverlay(project: NativeProject, rootFiles: readonly string[]) {
  const overlay: Overlay = new Map();
  const keepSource = new Set<string>();
  const seen = new Set(rootFiles);
  let frontier = rootFiles.filter(fileName => project.has(fileName));

  const follow = (imports: readonly string[], next: Set<string>) => {
    for (const imported of imports) {
      if (isOverlayable(imported) && project.has(imported) && !seen.has(imported)) {
        seen.add(imported);
        next.add(imported);
      }
    }
  };

  // A file's declarations expand the types its initializers build from imports, e.g. a zod `.extend()`, so the JSDoc goes with them.
  const documented = new Map<string, boolean>();
  const carriesDocumentedKeys = (fileName: string): boolean => {
    const known = documented.get(fileName);
    if (known !== undefined) {
      return known;
    }
    documented.set(fileName, false);
    const { documentsKeys, values } = project.sourceOf(fileName);
    const result = documentsKeys || values.some(carriesDocumentedKeys);
    documented.set(fileName, result);
    return result;
  };

  const keep = (fileName: string, next: Set<string>) => {
    if (keepSource.has(fileName)) {
      return;
    }
    keepSource.add(fileName);
    if (overlay.get(fileName)) {
      overlay.set(fileName, undefined);
      follow(project.importsOf(fileName), next);
    }
    project.sourceOf(fileName).values.forEach(imported => keep(imported, next));
  };

  while (frontier.length > 0) {
    // The rest are read from their source.
    project.declare(frontier.filter(fileName => !keepSource.has(fileName) && !carriesDocumentedKeys(fileName)));
    const next = new Set<string>();

    for (const fileName of frontier) {
      const { declared } = project.record(fileName);
      const served = declared?.failed || keepSource.has(fileName) || carriesDocumentedKeys(fileName) ? undefined : declared?.served;
      const { usesSource, constants } = project.sourceOf(fileName);
      if (usesSource) {
        constants.forEach(imported => keep(imported, next));
      }
      overlay.set(fileName, served);
      follow(served ? served.imports : project.importsOf(fileName), next);
    }

    frontier = [...next];
  }

  return overlay;
}

/** A compiler host that reads the overlay's declarations in place of TypeScript sources. */
export function createOverlayHost(overlay: Overlay, options: ts.CompilerOptions): ts.CompilerHost {
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) => {
    const served = overlay.get(compilerPath(fileName));
    return served ? ts.createSourceFile(fileName, served.text, languageVersionOrOptions) : getSourceFile(fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);
  };
  return host;
}

/**
 * Reads the project with tsrs. Inferring through function bodies is most of what generation spends its time
 * on, and the declarations already hold the result. `restore` can supply records from an earlier run.
 * Returns undefined when tsrs isn't installed or can't handle the project, and generation then reads the sources.
 */
export function readNativeProject(
  rootFiles: readonly string[],
  options: ts.CompilerOptions,
  overrides: ts.CompilerOptions | undefined,
  tsconfigPath: string | undefined,
  restore?: (project: NativeProject, tsrsVersion: string) => void,
) {
  const native = process.env.TSOA_NATIVE === 'off' ? undefined : loadNativeCompiler();
  if (!native) {
    return undefined;
  }

  const roots = rootFiles.map(compilerPath);
  try {
    const api = new native.API({ cwd: tsconfigPath ? path.dirname(tsconfigPath) : process.cwd() });
    try {
      const program = api.createProgram(roots, {
        ...(tsconfigPath ? api.parseConfigFile(tsconfigPath).options : {}),
        ...overrides,
        composite: false,
        declaration: true,
        declarationMap: false,
        emitDeclarationOnly: true,
        incremental: false,
        noEmit: false,
        removeComments: false,
        stripInternal: false,
      });
      const project = new NativeProject(program, options);
      restore?.(project, (require('tsrs/package.json') as { version: string }).version);
      return { project, overlay: collectOverlay(project, roots) };
    } finally {
      api.close();
    }
  } catch (error) {
    console.warn(`tsoa: reading TypeScript sources because tsrs failed: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}
