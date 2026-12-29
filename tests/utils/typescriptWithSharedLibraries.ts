import { statSync } from 'node:fs';
import * as ts from 'typescript';

// @ts-expect-error TypeScript refuses this for a CommonJS module, but Node knows the names it exports.
export * from 'typescript';

interface SharedFile {
  /** Changes when the file on disk does. */
  stamp: string;
  file: ts.SourceFile | undefined;
}

const libraries = new Map<string, SharedFile>();

const isLibrary = (fileName: string) => fileName.endsWith('.d.ts') && fileName.includes('/node_modules/');

/**
 * TypeScript's `createProgram`, except that programs with the same options share the parsed declarations of
 * installed packages. Every test that generates metadata builds a program, and parsing these took most of its time.
 */
export function createProgram(rootNames: readonly string[], options: ts.CompilerOptions, host = ts.createCompilerHost(options)): ts.Program {
  const settings = JSON.stringify(options);
  const getSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersionOrOptions, ...rest) => {
    const stats = isLibrary(fileName) ? statSync(fileName, { throwIfNoEntry: false }) : undefined;
    if (!stats) {
      return getSourceFile(fileName, languageVersionOrOptions, ...rest);
    }
    const key = JSON.stringify([fileName, settings, languageVersionOrOptions]);
    const stamp = `${stats.ino}:${stats.size}:${stats.ctimeMs}`;
    let shared = libraries.get(key);
    if (shared?.stamp !== stamp) {
      shared = { stamp, file: getSourceFile(fileName, languageVersionOrOptions, ...rest) };
      libraries.set(key, shared);
    }
    return shared.file;
  };
  return ts.createProgram(rootNames, options, host);
}
