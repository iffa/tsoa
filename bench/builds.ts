import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as ts from 'typescript';

const root = path.resolve(import.meta.dirname, '..');
export const cache = path.join(import.meta.dirname, '.cache');

const link = (target: string, at: string) => {
  fs.rmSync(at, { recursive: true, force: true });
  fs.symlinkSync(target, at, 'junction');
};

/** Installs a published version with the dependencies an application would get. */
function installPublished(version: string) {
  const directory = path.join(cache, 'published', version);
  if (!fs.existsSync(path.join(directory, 'node_modules', '@iffa', 'tsoa-cli'))) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    const { devDependencies } = JSON.parse(fs.readFileSync(path.join(root, 'packages/cli/package.json'), 'utf8')) as { devDependencies: { tsrs: string } };
    const packages = [`@iffa/tsoa-cli@${version}`, `@iffa/tsoa-runtime@${version}`, 'express@5', 'multer@2', '@types/express@5', '@types/node@24', `tsrs@${devDependencies.tsrs}`];
    execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--legacy-peer-deps', ...packages], { cwd: directory, stdio: 'ignore', shell: process.platform === 'win32' });
  }
  return directory;
}

/**
 * Returns a folder whose node_modules hold the build. `local` is this checkout's dist on top of the
 * baseline's dependencies, so both sides run the same Express and the same compilers.
 */
export function resolveBuild(name: string, baseline: string) {
  if (name !== 'local') {
    return installPublished(name);
  }
  const directory = path.join(cache, 'local');
  fs.rmSync(directory, { recursive: true, force: true });
  fs.cpSync(installPublished(baseline), directory, { recursive: true, verbatimSymlinks: true });
  for (const name of ['runtime', 'cli']) {
    const target = path.join(directory, 'node_modules', '@iffa', `tsoa-${name}`);
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    fs.cpSync(path.join(root, 'packages', name, 'dist'), path.join(target, 'dist'), { recursive: true });
    fs.copyFileSync(path.join(root, 'packages', name, 'package.json'), path.join(target, 'package.json'));
  }
  return directory;
}

/** Points a project at a build, so the project's imports and the CLI resolve to it. */
export function useBuild(project: string, build: string) {
  link(path.join(build, 'node_modules'), path.join(project, 'node_modules'));
}

/** Compiles the project the way a type-stripping compiler such as swc does. */
export function compileProject(project: string) {
  const output = path.join(project, 'build');
  fs.rmSync(output, { recursive: true, force: true });
  for (const file of fs.readdirSync(path.join(project, 'src'), { recursive: true, encoding: 'utf8' })) {
    if (!file.endsWith('.ts')) {
      continue;
    }
    const { outputText } = ts.transpileModule(fs.readFileSync(path.join(project, 'src', file), 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, experimentalDecorators: true, verbatimModuleSyntax: true },
    });
    const target = path.join(output, file.replace(/\.ts$/, '.js'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    // Node needs the extension that `module: Preserve` lets a project leave out.
    fs.writeFileSync(target, outputText.replace(/(from '\.[^']*?)(\.js)?';/g, "$1.js';"));
  }
}
