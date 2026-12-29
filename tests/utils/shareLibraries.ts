import { registerHooks } from 'node:module';

const typescript = new URL('./typescriptWithSharedLibraries.ts', import.meta.url).href;

/** Gives the metadata generator a `createProgram` that shares parsed libraries between tests. */
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === 'typescript' && context.parentURL?.includes('/packages/cli/src/metadataGeneration/metadataGenerator.ts')
      ? { url: typescript, format: 'module', shortCircuit: true }
      : nextResolve(specifier, context),
});
