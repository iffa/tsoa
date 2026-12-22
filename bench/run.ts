import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { cache, compileProject, resolveBuild, useBuild } from './builds.ts';
import { measureBoot, measureGeneration, measureHttp, measureInProcess, measureStable, printRows, type Row } from './measure.ts';
import { writeSyntheticApi } from './synthetic.ts';

const { values } = parseArgs({
  options: {
    before: { type: 'string', default: '7.1.4' },
    after: { type: 'string', default: 'local' },
    full: { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    seed: { type: 'string', default: '1' },
    controllers: { type: 'string' },
    only: { type: 'string', default: 'generation,process,http' },
    json: { type: 'string' },
  },
});

const controllers = Number(values.controllers ?? (values.full ? 350 : 120));
const areas = new Set(values.check ? ['stable'] : values.only.split(','));

/** How far `--check` lets a stable measure rise. */
const allowed = 1.03;

const setUp = (side: 'before' | 'after') => {
  const project = path.join(cache, 'projects', side);
  fs.rmSync(project, { recursive: true, force: true });
  const routes = writeSyntheticApi(project, { controllers, seed: Number(values.seed) });
  useBuild(project, resolveBuild(values[side], values.before === 'local' ? values.after : values.before));
  const { status, stderr } = spawnSync(process.execPath, ['node_modules/@iffa/tsoa-cli/dist/bin.js', 'spec-and-routes'], { cwd: project, encoding: 'utf8' });
  if (status !== 0) {
    throw new Error(`Generation failed for ${values[side]}:\n${stderr}`);
  }
  compileProject(project);
  return { project, routes };
};

const before = setUp('before');
const after = setUp('after');
const projects = { before: before.project, after: after.project };
console.log(`${before.routes} routes, ${controllers} controllers, seed ${values.seed}, Node ${process.version}\n`);

const rows: Row[] = [];
if (areas.has('generation')) {
  rows.push(...(await measureGeneration(projects, values.full ? 14 : 5)));
}
if (areas.has('process')) {
  rows.push(...(await measureBoot(projects, values.full ? 30 : 10)));
  rows.push(...(await measureInProcess(projects, values.full ? { processes: 10, rounds: 40, warmup: 10 } : { processes: 4, rounds: 25, warmup: 10 })));
}
if (areas.has('http')) {
  rows.push(...(await measureHttp(projects, values.full ? { processes: 8, rounds: 60, warmup: 12, block: 400 } : { processes: 3, rounds: 30, warmup: 10, block: 250 })));
}

if (areas.has('stable')) {
  rows.push(...(await measureStable(projects, 5)));
}

printRows(rows, { before: values.before, after: values.after });
if (values.json) {
  fs.writeFileSync(values.json, JSON.stringify({ controllers, seed: values.seed, node: process.version, rows }, null, 2));
}
const worse = rows.filter(row => row.ratio > allowed && row.low > 1);
if (values.check && worse.length > 0) {
  console.error(`\nMore than ${Math.round((allowed - 1) * 100)}% above ${values.before}: ${worse.map(row => `${row.area}, ${row.metric}`).join('; ')}`);
  process.exit(1);
}
process.exit();
