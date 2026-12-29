import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { index: 'src/index.ts', templates: 'src/routeGeneration/templates/index.ts' },
  platform: 'node',
  target: 'node26',
  format: 'esm',
  fixedExtension: false,
  dts: { resolver: 'tsc' },
  sourcemap: true,
  deps: { neverBundle: true },
});
