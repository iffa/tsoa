import type { Tsoa } from '@iffa/tsoa-runtime';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as v8 from 'node:v8';
import * as ts from 'typescript';
import { compilerPath, hashText, isOverlayable, isOwnModule, UNKNOWN_FILE, type FileRecord, type NativeProject, type Overlay } from './nativeDeclarations';

interface Result {
  /** Hash of every text the checker read from the project. */
  key: string;
  /** The same, with line numbers. */
  exactKey: string;
  warnings: string[];
  metadata: Tsoa.Metadata;
  /** Files that the checker read and the key doesn't cover, with their hashes. The compilers resolve some imports differently. */
  others: ReadonlyArray<readonly [fileName: string, hash: string | undefined]>;
}

interface StoredRecord extends FileRecord {
  /** Whether the file declares something that files see without importing it. */
  global: boolean;
}

interface Stored {
  /** Hash of everything besides the project's own files. */
  environment: string;
  records: Map<string, StoredRecord>;
  result?: Result;
}

let shared = Buffer.allocUnsafe(1 << 20);

/** Reads into memory that the next read uses again. Thousands of buffers would raise the run's peak memory. */
function read(fileName: string) {
  let descriptor: number;
  try {
    descriptor = fs.openSync(fileName, 'r');
  } catch {
    return undefined;
  }
  try {
    let length = 0;
    for (let count = -1; count !== 0; length += count) {
      if (length === shared.length) {
        shared = Buffer.concat([shared], shared.length * 2);
      }
      count = fs.readSync(descriptor, shared, length, shared.length - length, null);
    }
    return shared.subarray(0, length);
  } catch {
    return undefined;
  } finally {
    fs.closeSync(descriptor);
  }
}

/** Undefined for a file that doesn't exist. */
const hashFile = (fileName: string) => {
  const content = read(fileName);
  return content && hashText(content);
};

/** The time according to the file system, whose clock can differ from this computer's. 0 when the directory isn't writable. */
function fileSystemTime(directory: string) {
  const probe = path.join(directory, `.clock-${process.pid}`);
  try {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(probe, '.');
    const { ctimeMs } = fs.statSync(probe);
    fs.rmSync(probe);
    return ctimeMs;
  } catch {
    return 0;
  }
}

const CHECKSUM_LENGTH = 32;

/** Covers this module as well, so another build of tsoa never reads the content. */
const checksum = (content: Buffer) =>
  createHash('sha256')
    .update(fs.readFileSync(fileURLToPath(import.meta.url)))
    .update(content)
    .digest();

const withAncestors = (directory: string): string[] => {
  const parent = path.dirname(directory);
  return parent === directory ? [directory] : [directory, ...withAncestors(parent)];
};

/** Package managers rewrite one of these when they change what is installed. */
const INSTALL_STATE = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  '.pnp.cjs',
  'node_modules/.package-lock.json',
  'node_modules/.modules.yaml',
  'node_modules/.yarn-state.yml',
];

/** The files that generation depends on besides the project's own. Some may not exist. */
function environmentFiles(fileNames: readonly string[]) {
  const installed = new Set<string>();
  const own = new Set<string>();
  const addWithAncestors = (directory: string) => {
    if (!own.has(directory)) {
      own.add(directory);
      addWithAncestors(path.dirname(directory));
    }
  };
  addWithAncestors(process.cwd());
  for (const fileName of fileNames) {
    const [dependency] = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/.exec(fileName) ?? [];
    if (dependency) {
      installed.add(dependency);
    } else {
      // The compiler's names have forward slashes on Windows too.
      addWithAncestors(path.normalize(path.dirname(fileName)));
    }
  }
  const generator = path.dirname(fileURLToPath(import.meta.url));
  return [
    ...fileNames.filter(fileName => !isOverlayable(fileName)),
    ...[...installed, ...own].map(directory => path.join(directory, 'package.json')),
    ...withAncestors(process.cwd()).flatMap(directory => INSTALL_STATE.map(name => path.join(directory, name))),
    ...fs
      .readdirSync(generator)
      .filter(name => name.endsWith('.js'))
      .map(name => path.join(generator, name)),
  ];
}

/** Most files start with an import or an export, and those needn't be parsed. */
function startsAsModule(text: string) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text);
  const first = scanner.scan();
  // `import name` can also be an alias of a namespace, and `import(` and `import.meta` are expressions.
  return (
    first === ts.SyntaxKind.ExportKeyword ||
    (first === ts.SyntaxKind.ImportKeyword && [ts.SyntaxKind.OpenBraceToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.StringLiteral].includes(scanner.scan()))
  );
}

/** May also say so about a file that doesn't. An edit to it then costs time. */
const declaresGlobals = (fileName: string, text: string) =>
  (/\bdeclare\b/.test(text) && /\b(global|module)\b/.test(text)) ||
  /^\s*\/\/\/\s*<reference/m.test(text) ||
  !(startsAsModule(text) || ts.isExternalModule(ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest)));

/**
 * Drops the declarations that an edit may have changed and emits them again. A file's declarations depend
 * on its own text and on the declarations it can see: those of its imports, and what they import in turn.
 * An edit that leaves a file's own declarations the same therefore stops there, as in TypeScript's
 * incremental builds.
 */
function refresh(project: NativeProject, records: ReadonlyMap<string, StoredRecord>, edited: readonly string[], previous: ReadonlyMap<string, StoredRecord>) {
  const signatures = new Map([...previous].flatMap(([fileName, { declared }]) => (declared ? [[fileName, declared.signature] as const] : [])));
  const emitted = new Set<string>();
  let importers: Map<string, string[]> | undefined;

  const invert = (importsOf: (fileName: string) => readonly string[]) => {
    const inverted = new Map<string, string[]>();
    for (const fileName of project.fileNames.filter(isOwnModule)) {
      for (const imported of importsOf(fileName)) {
        const list = inverted.get(imported);
        if (list) {
          list.push(fileName);
        } else {
          inverted.set(imported, [fileName]);
        }
      }
    }
    return inverted;
  };

  let pending = [...edited];
  while (pending.length > 0) {
    pending.forEach(fileName => {
      emitted.add(fileName);
      project.record(fileName).declared = undefined;
    });
    project.declare(pending);
    const changed = pending.filter(fileName => signatures.get(fileName) !== project.record(fileName).declared?.signature);
    if (changed.length === 0) {
      return;
    }
    const outdated = new Set<string>();
    const reachesEveryFile = changed.some(fileName => records.get(fileName)?.global || previous.get(fileName)?.global);
    if (!reachesEveryFile) {
      importers ??= invert(fileName => project.importsOf(fileName));
      const seenBy = invert(fileName => project.record(fileName).declared?.imports ?? project.importsOf(fileName));
      const visible = new Set([...changed, UNKNOWN_FILE]);
      for (const fileName of visible) {
        seenBy.get(fileName)?.forEach(importer => visible.add(importer));
        importers.get(fileName)?.forEach(importer => outdated.add(importer));
      }
    }
    pending = [...outdated].filter(fileName => signatures.has(fileName) && !emitted.has(fileName));
    if (reachesEveryFile || pending.length > signatures.size / 4) {
      // The walk emits again what it still needs, in fewer calls than this would.
      signatures.forEach((_signature, fileName) => (project.record(fileName).declared = undefined));
      return;
    }
  }
}

/** Keeps declarations and metadata on disk, so a run only repeats the work that an edit can change. */
export class GenerationCache {
  private readonly started: number;
  private readonly records: Stored['records'] = new Map();
  private environment?: string;
  private environmentFiles: string[] = [];
  private result?: Result;
  private current?: Pick<Result, 'key' | 'exactKey'>;
  private overlaid: Overlay = new Map();
  private dirty = true;

  constructor(private readonly file: string) {
    this.started = fileSystemTime(path.dirname(file));
  }

  /** The cache of the project in the working directory, or undefined without a node_modules to keep it in. */
  static open(...entry: unknown[]): GenerationCache | undefined {
    const modules = withAncestors(process.cwd())
      .map(directory => path.join(directory, 'node_modules'))
      .find(directory => fs.existsSync(directory));
    return modules && process.env.TSOA_CACHE !== 'off' ? new GenerationCache(path.join(modules, '.cache', 'tsoa', hashText(JSON.stringify([process.cwd(), entry])))) : undefined;
  }

  /** Restores the declarations that are still right for the project's files. It compares contents, because a file's times can lie. */
  restore(project: NativeProject, settings: unknown, configFiles: readonly string[]) {
    const stored = this.load();
    this.environmentFiles = [...environmentFiles(project.fileNames), ...configFiles];
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
    this.environment = hashText(JSON.stringify([ts.version, process.version, timeZone, settings, project.fileNames, this.environmentFiles.map(hashFile)]));
    const previous: Stored['records'] = stored?.environment === this.environment ? stored.records : new Map();
    this.result = previous.size > 0 ? stored?.result : undefined;

    const edited: string[] = [];
    for (const fileName of project.fileNames.filter(isOverlayable)) {
      const source = read(fileName) ?? Buffer.alloc(0);
      const hash = hashText(source);
      let record = previous.get(fileName);
      if (record?.hash !== hash) {
        edited.push(fileName);
        record = { hash, global: declaresGlobals(fileName, source.toString()) };
      }
      this.records.set(fileName, record);
      project.records.set(fileName, record);
    }
    this.dirty = previous.size === 0 || edited.length > 0;
    if (previous.size > 0 && edited.length > 0) {
      refresh(project, this.records, edited, previous);
    }
  }

  /** The metadata of the last run, when the checker would read the same texts again. */
  metadata(project: NativeProject, overlay: Overlay): Tsoa.Metadata | undefined {
    this.overlaid = overlay;
    const files = [...overlay.keys()].sort();
    const keyOf = (hash: (fileName: string) => string) => hashText(files.map(fileName => `${fileName}\0${hash(fileName)}`).join('\n'));
    this.current = {
      key: keyOf(fileName => overlay.get(fileName)?.outline ?? project.record(fileName).hash),
      exactKey: keyOf(fileName => overlay.get(fileName)?.hash ?? project.record(fileName).hash),
    };
    const { result, current } = this;
    const moved = result?.exactKey !== current.exactKey;
    // A warning names a line, so it's only right for the same lines.
    if (!result || result.key !== current.key || result.others.some(([fileName, hash]) => hashFile(fileName) !== hash) || (moved && result.warnings.length > 0)) {
      return undefined;
    }
    for (const { location, name, methods } of moved ? result.metadata.controllers : []) {
      const lines = project.record(compilerPath(location)).source?.methodLines;
      for (const method of methods) {
        method.sourceLine = lines?.get(`${name}.${method.name}`);
        if (method.sourceLine === undefined) {
          return undefined;
        }
      }
    }
    this.result = { ...result, ...current };
    result.warnings.forEach(warning => console.warn(warning));
    return result.metadata;
  }

  /** Stores the run's work. Pass no metadata when the stored one still applies, and mark metadata that another run can't use. */
  save(project: NativeProject, fresh?: Pick<Result, 'metadata' | 'warnings'> & { filesRead: readonly string[]; reusable: boolean }) {
    if ((!this.dirty && !fresh) || !this.current || !this.environment) {
      return;
    }
    const others = fresh?.filesRead.filter(fileName => !this.overlaid.has(fileName) && (isOverlayable(fileName) || !project.has(fileName))) ?? [];
    if (![...project.fileNames, ...this.environmentFiles, ...others].every(fileName => this.isSettled(fileName))) {
      return;
    }
    let { result } = this;
    if (fresh) {
      const { metadata, warnings, reusable } = fresh;
      result = reusable ? { ...this.current, metadata, warnings, others: others.map(fileName => [fileName, hashFile(fileName)] as const) } : undefined;
    }
    const stored: Stored = { environment: this.environment, records: this.records, result };
    // Two runs at once can mix their writes, and a killed run leaves half of one. `load` rejects both.
    const temporary = `${this.file}.tmp`;
    try {
      const content = v8.serialize(stored);
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(temporary, checksum(content));
      fs.appendFileSync(temporary, content);
      fs.renameSync(temporary, this.file);
    } catch {
      // Without a cache the next run takes longer, and that's all.
    }
  }

  /**
   * Whether a file is the same as before the run. One that changed during it may have been read before and
   * after the change. Some clocks for change times lag a little, and some file systems only keep whole seconds.
   */
  private isSettled(fileName: string) {
    const changed = fs.statSync(fileName, { throwIfNoEntry: false })?.ctimeMs ?? 0;
    return changed < this.started - (changed % 1000 === 0 ? 2000 : 20);
  }

  private load(): Stored | undefined {
    try {
      const file = fs.readFileSync(this.file);
      const content = file.subarray(CHECKSUM_LENGTH);
      return file.subarray(0, CHECKSUM_LENGTH).equals(checksum(content)) ? (v8.deserialize(content) as Stored) : undefined;
    } catch {
      return undefined;
    }
  }
}
