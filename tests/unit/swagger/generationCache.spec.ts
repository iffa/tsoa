import { GenerationCache } from '@iffa/tsoa-cli/metadataGeneration/generationCache';
import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { expect } from 'chai';
import 'mocha';
import fs, { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import type { CompilerOptions } from 'typescript';

const tests = resolve(import.meta.dirname, '../..');

/** Remembers whether the last run took its metadata from the cache. */
class ObservedCache extends GenerationCache {
  public reused = false;

  public override metadata(...args: Parameters<GenerationCache['metadata']>) {
    const metadata = super.metadata(...args);
    this.reused = metadata !== undefined;
    return metadata;
  }
}

describe('Generation cache', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tests, '.generation-cache-'));
    cpSync(join(tests, 'fixtures/native-declarations'), directory, { recursive: true });
  });
  afterEach(() => rmSync(directory, { recursive: true, force: true }));

  const generate = (cache?: GenerationCache, compilerOptions?: CompilerOptions) =>
    new MetadataGenerator(join(directory, 'nativeController.ts'), compilerOptions, undefined, undefined, [], 'double', join(tests, 'tsconfig.json'), cache).Generate();

  /** Generates with the cache and without it, expects the same metadata, and reports whether the cache supplied it. */
  const run = async (compilerOptions?: CompilerOptions) => {
    // A file that changed right before a run isn't trusted yet.
    await setTimeout(50);
    const cache = new ObservedCache(join(directory, 'cache'));
    const metadata = generate(cache, compilerOptions);
    const fresh = generate(undefined, compilerOptions);
    expect(metadata).to.deep.equal(fresh);
    return cache.reused;
  };

  const edit = (name: string, from: string, to: string) => {
    const file = join(directory, name);
    const text = readFileSync(file, 'utf8');
    expect(text).to.include(from);
    writeFileSync(file, text.replace(from, to));
  };

  it('reuses metadata when nothing changed', async () => {
    expect(await run()).to.equal(false);
    expect(await run()).to.equal(true);
  }).timeout(30_000);

  const harmless: Array<[description: string, file: string, from: string, to: string]> = [
    ['a method body', 'nativeController.ts', 'return makeThing(true);', 'const flag = true;\n\n    return makeThing(flag);'],
    ['a function body whose type stays the same', 'service.ts', "{ id: 'x' }", "{ id: 'y' }"],
    ['middleware arguments', 'nativeController.ts', '@Middlewares(passThrough)', '@Middlewares(passThrough,\n    passThrough)'],
  ];
  for (const [description, file, from, to] of harmless) {
    it(`reuses metadata after an edit to ${description}`, async () => {
      await run();
      edit(file, from, to);
      expect(await run()).to.equal(true);
    }).timeout(30_000);
  }

  const visible: typeof harmless = [
    ['a type', 'model.ts', '  id: string;', '  id: string;\n  size?: number;'],
    ['an inferred return type two files away', 'service.ts', 'extra: true as const', "extra: 'yes' as const"],
    ['a description', 'model.ts', '/** A widget */', '/** A small widget */'],
    ['a validator', 'model.ts', '^[a-z]+$', '^[a-z0-9]+$'],
    ['a constant a decorator reads', 'constants.ts', "'native-declarations'", "'renamed'"],
    ['a constant behind a parameter default', 'baseLimit.ts', '25', '26'],
    ['the JSDoc of a schema key', 'schema.ts', 'Where the confirmation goes', 'Where the receipt goes'],
    ['a property initializer', 'model.ts', 'count = 7', 'count = 8'],
    ['a default in a mixin', 'mixin.ts', 'version = 1', 'version = 2'],
    ['a decorator', 'nativeController.ts', "@Get('inferred')", "@Get('guessed')"],
  ];
  for (const [description, file, from, to] of visible) {
    it(`generates again after an edit to ${description}`, async () => {
      await run();
      edit(file, from, to);
      expect(await run()).to.equal(false);
      expect(await run()).to.equal(true);
    }).timeout(30_000);
  }

  it('generates again after an edit to a type that files use without an import', async () => {
    writeFileSync(join(directory, 'globals.ts'), 'declare namespace App {\n  export interface Account {\n    id: string;\n  }\n}\n');
    writeFileSync(
      join(directory, 'accountController.ts'),
      `import { Controller, Get, Route } from '@iffa/tsoa-runtime';
declare const load: () => App.Account;

@Route('accounts')
export class AccountController extends Controller {
  @Get()
  public first() {
    return { accountId: load().id };
  }
}
`,
    );
    writeFileSync(join(directory, 'nativeController.ts'), `import './globals';\nimport './accountController';\n${readFileSync(join(directory, 'nativeController.ts'), 'utf8')}`);
    await run();
    edit('globals.ts', 'id: string', 'id: number');
    expect(await run()).to.equal(false);
  }).timeout(30_000);

  it('keeps line numbers right when an edit is undone', async () => {
    await run();
    edit('nativeController.ts', 'return onlyInBody()', '\n\nreturn onlyInBody()');
    expect(await run()).to.equal(true);
    edit('nativeController.ts', '\n\nreturn onlyInBody()', 'return onlyInBody()');
    expect(await run()).to.equal(true);
  }).timeout(30_000);

  it('generates again when a new file takes over an import', async () => {
    writeFileSync(
      join(directory, 'service.d.ts'),
      'export declare function makeThing(flag: boolean): { fromDeclarations: string };\nexport declare function loadWidget(): Promise<{ fromDeclarations: string }>;\n',
    );
    rmSync(join(directory, 'service.ts'));
    await run();
    writeFileSync(join(directory, 'service.ts'), "export const makeThing = (flag: boolean) => ({ flag });\nexport const loadWidget = async () => ({ id: 'x' });\n");
    expect(await run()).to.equal(false);
  }).timeout(30_000);

  for (const [extension, compilerOptions] of [
    ['d.ts', undefined],
    ['js', { allowJs: true }],
  ] as const) {
    it(`generates again after an edit behind a .${extension} file`, async () => {
      const bridge = { 'd.ts': "export declare const made: ReturnType<typeof import('./hidden').make>;\n", js: "import { make } from './hidden';\nexport const made = make();\n" };
      writeFileSync(join(directory, 'hidden.ts'), 'export const make = () => ({ first: 1 });\n');
      writeFileSync(join(directory, `bridge.${extension}`), bridge[extension]);
      writeFileSync(join(directory, 'relay.ts'), "import { made } from './bridge';\nexport const relay = () => ({ made });\n");
      edit('model.ts', '  id: string;', '  id: string;\n  relayed: ReturnType<typeof relay>;');
      writeFileSync(join(directory, 'model.ts'), `import { relay } from './relay';\n${readFileSync(join(directory, 'model.ts'), 'utf8')}`);
      await run(compilerOptions);
      expect(await run(compilerOptions)).to.equal(true);
      edit('hidden.ts', 'first', 'second');
      expect(await run(compilerOptions)).to.equal(false);
    }).timeout(30_000);
  }

  it('does not keep metadata that holds the time of the run', async () => {
    edit('nativeController.ts', '@Query() color', '@Query() since: Date = new Date(), @Query() color');
    await setTimeout(50);
    generate(new GenerationCache(join(directory, 'cache')));
    const cache = new ObservedCache(join(directory, 'cache'));
    generate(cache);
    expect(cache.reused).to.equal(false);
  }).timeout(30_000);

  it('does not trust a recent change time in whole seconds', async () => {
    const { statSync } = fs;
    const coarse = (...args: Parameters<typeof statSync>) => {
      const stats = statSync(...args);
      return stats && Object.assign(stats, { ctimeMs: Math.floor(Number(stats.ctimeMs) / 1000) * 1000 });
    };
    fs.statSync = coarse as typeof statSync;
    syncBuiltinESMExports();
    try {
      expect(await run()).to.equal(false);
      expect(await run()).to.equal(false);
      await setTimeout(3000);
      expect(await run()).to.equal(false);
      expect(await run()).to.equal(true);
    } finally {
      fs.statSync = statSync;
      syncBuiltinESMExports();
    }
  }).timeout(60_000);

  it('repeats warnings when it reuses metadata', async () => {
    edit('model.ts', '  id: string;', '  id: string;\n  /** Assumed to be a string */\n  key: keyof { [key: `a${string}`]: 1 };');
    const warnings: string[] = [];
    const { warn } = console;
    console.warn = (...args: unknown[]) => void warnings.push(String(args[0]));
    try {
      const cached = () => generate(new GenerationCache(join(directory, 'cache')));
      await setTimeout(50);
      cached();
      const first = warnings.splice(0);
      cached();
      expect(first).to.have.length.greaterThan(0);
      expect(warnings).to.deep.equal(first);
    } finally {
      console.warn = warn;
    }
  }).timeout(30_000);

  it('ignores a damaged cache file', async () => {
    writeFileSync(join(directory, 'cache'), 'not a cache');
    expect(await run()).to.equal(false);
    expect(await run()).to.equal(true);
  }).timeout(30_000);

  it('ignores a cache file whose text was altered', async () => {
    await run();
    const file = join(directory, 'cache');
    const content = readFileSync(file);
    const description = content.indexOf('A widget');
    expect(description).to.be.greaterThan(0);
    content.write('B', description);
    writeFileSync(file, content);
    expect(await run()).to.equal(false);
    expect(await run()).to.equal(true);
  }).timeout(30_000);

  it('does not store a run whose files changed during it', () => {
    writeFileSync(join(directory, 'baseLimit.ts'), 'export const BASE_LIMIT = 30;\n');
    generate(new GenerationCache(join(directory, 'cache')));
    const cache = new ObservedCache(join(directory, 'cache'));
    generate(cache);
    expect(cache.reused).to.equal(false);
  }).timeout(30_000);

  it('goes by the clock of the file system when the computer has another time', () => {
    const { now } = Date;
    Date.now = () => now() + 3_600_000;
    try {
      writeFileSync(join(directory, 'baseLimit.ts'), 'export const BASE_LIMIT = 30;\n');
      generate(new GenerationCache(join(directory, 'cache')));
      const cache = new ObservedCache(join(directory, 'cache'));
      generate(cache);
      expect(cache.reused).to.equal(false);
    } finally {
      Date.now = now;
    }
  }).timeout(30_000);
});
