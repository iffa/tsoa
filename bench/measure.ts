import { fork, spawnSync, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Commands } from './server.ts';
import { compare, quantile, type Comparison, type Round } from './stats.ts';
import type { BenchRequest } from './synthetic.ts';

export interface Row extends Comparison {
  area: string;
  metric: string;
  unit: 'ms' | 'us' | 'MB' | 'KB' | 'requests/s' | 'count';
}

type Sides<T> = { before: T; after: T };
type Side = keyof Sides<unknown>;

/** Alternates which build goes first, so warming and thermal drift cancel out. */
const order = (round: number): Side[] => (round % 2 === 0 ? ['before', 'after'] : ['after', 'before']);

async function measureSides<T>(round: number, run: (side: Side) => T | Promise<T>): Promise<Sides<T>> {
  const result: Partial<Sides<T>> = {};
  for (const side of order(round)) {
    result[side] = await run(side);
  }
  return result as Sides<T>;
}

/** Collects paired rounds per metric and turns them into rows. */
class Recorder {
  private readonly metrics = new Map<string, { row: Pick<Row, 'area' | 'metric' | 'unit'>; summary?: (values: readonly number[]) => number; rounds: Round[] }>();

  /** The process pair that the next samples come from. */
  pair = 0;

  add(area: string, metric: string, unit: Row['unit'], samples: Sides<number | number[]>, summary?: (values: readonly number[]) => number) {
    const key = `${area} ${metric}`;
    const entry = this.metrics.get(key) ?? { row: { area, metric, unit }, summary, rounds: [] };
    entry.rounds.push({ pair: this.pair, before: [samples.before].flat(), after: [samples.after].flat() });
    this.metrics.set(key, entry);
  }

  rows(): Row[] {
    return [...this.metrics.values()].map(({ row, summary, rounds }) => ({ ...row, ...compare(rounds, summary) }));
  }
}

const each = <T>(sides: Sides<T>, pick: (value: T) => number): Sides<number> => ({ before: pick(sides.before), after: pick(sides.after) });

/** Runs the CLI in both projects by turns. The first run of each fills the disk cache and doesn't count. */
export async function measureGeneration(projects: Sides<string>, rounds: number, prepare: (side: Side) => void = () => {}, label = 'generation'): Promise<Row[]> {
  const recorder = new Recorder();
  const run = (side: Side) => {
    prepare(side);
    const report = path.join(projects[side], '.usage.json');
    const cli = path.join(projects[side], 'node_modules/@iffa/tsoa-cli/dist/bin.js');
    const begin = performance.now();
    const { status, stderr } = spawnSync(process.execPath, ['--import', new URL('./report-usage.mjs', import.meta.url).href, cli, 'spec-and-routes'], {
      cwd: projects[side],
      env: { ...process.env, BENCH_USAGE_FILE: report },
      encoding: 'utf8',
    });
    const wall = performance.now() - begin;
    if (status !== 0) {
      throw new Error(`Generation failed in ${projects[side]}:\n${stderr}`);
    }
    return { wall, ...(JSON.parse(fs.readFileSync(report, 'utf8')) as { cpu: number; rss: number }) };
  };
  await measureSides(0, run);
  for (let round = 0; round < rounds; round++) {
    recorder.pair = round;
    const result = await measureSides(round, run);
    recorder.add(
      label,
      'wall time',
      'ms',
      each(result, value => value.wall),
    );
    recorder.add(
      label,
      'CPU in Node',
      'ms',
      each(result, value => value.cpu / 1000),
    );
    recorder.add(
      label,
      'peak memory',
      'MB',
      each(result, value => value.rss / 1024),
    );
  }
  return recorder.rows();
}

class Server {
  private readonly pending = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  private next = 0;

  private readonly child: ChildProcess;

  private constructor(child: ChildProcess) {
    this.child = child;
    child.on('message', (message: { id: number; result: never; error?: string }) => {
      const call = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) {
        call?.reject(new Error(message.error));
      } else {
        call?.resolve(message.result);
      }
    });
    child.on('exit', code => this.pending.forEach(call => call.reject(new Error(`The measured process exited with ${code}`))));
  }

  static start(project: string, mode: 'http' | 'dispatch') {
    const child = fork(new URL('./server.ts', import.meta.url), [project, mode], {
      execArgv: ['--expose-gc', '--no-warnings'],
      serialization: 'json',
      env: { ...process.env, NODE_ENV: 'production' },
    });
    return new Promise<Server>((resolve, reject) => {
      child.once('message', () => resolve(new Server(child)));
      child.once('exit', code => reject(new Error(`The measured process exited with ${code} before it was ready`)));
    });
  }

  call<Command extends keyof Commands>(command: Command): Promise<Awaited<ReturnType<Commands[Command]>>> {
    return new Promise((resolve, reject) => {
      this.pending.set(++this.next, { resolve, reject });
      this.child.send({ id: this.next, command });
    });
  }

  stop() {
    this.child.removeAllListeners();
    this.child.kill();
  }
}

/** Loads and registers the routes in fresh processes. */
export async function measureBoot(projects: Sides<string>, processes: number): Promise<Row[]> {
  const recorder = new Recorder();
  for (let pair = 0; pair < processes; pair++) {
    recorder.pair = pair;
    const boot = await measureSides(pair, async side => {
      const server = await Server.start(projects[side], 'dispatch');
      const result = await server.call('boot');
      server.stop();
      return result;
    });
    recorder.add(
      'boot',
      'load and register',
      'ms',
      each(boot, value => value.total),
    );
    recorder.add(
      'boot',
      'heap held',
      'MB',
      each(boot, value => value.heap / 1e6),
    );
    recorder.add(
      'boot',
      'allocated',
      'MB',
      each(boot, value => value.allocated / 1e6),
    );
    recorder.add(
      'boot',
      'compiled routes file',
      'MB',
      each(boot, value => value.routesBytes / 1e6),
    );
  }
  return recorder.rows();
}

/** First requests, validation and dispatch, without a network. Each process pair starts fresh. */
export async function measureInProcess(projects: Sides<string>, { processes, rounds, warmup }: { processes: number; rounds: number; warmup: number }): Promise<Row[]> {
  const recorder = new Recorder();
  const count = (JSON.parse(fs.readFileSync(path.join(projects.before, 'requests.json'), 'utf8')) as BenchRequest[]).length;
  for (let pair = 0; pair < processes; pair++) {
    recorder.pair = pair;
    const servers = await measureSides(pair, side => Server.start(projects[side], 'dispatch'));
    try {
      const first = await measureSides(pair, side => servers[side].call('first'));
      recorder.add(
        'first request',
        'every route, total',
        'ms',
        each(first, value => value.times.reduce((sum, time) => sum + time, 0) / 1000),
      );
      recorder.add('first request', 'p99 route', 'us', { before: first.before.times, after: first.after.times }, values => quantile(values, 0.99));
      recorder.add(
        'first request',
        'heap held after',
        'MB',
        each(first, value => value.heap / 1e6),
      );

      for (let round = -warmup; round < rounds; round++) {
        const validate = await measureSides(round, side => servers[side].call('validate'));
        const dispatch = await measureSides(round, side => servers[side].call('dispatchAll'));
        const parse = round % 5 === 0 ? await measureSides(round, side => servers[side].call('parseBodies')) : undefined;
        if (round < 0) {
          continue;
        }
        recorder.add(
          'validation',
          'per request',
          'us',
          each(validate, value => value.wall / count),
        );
        recorder.add(
          'validation',
          'allocated per request',
          'KB',
          each(validate, value => value.allocated / count / 1e3),
        );
        recorder.add(
          'dispatch',
          'per request',
          'us',
          each(dispatch, value => value.wall / count),
        );
        recorder.add(
          'dispatch',
          'CPU per request',
          'us',
          each(dispatch, value => value.cpu / count),
        );
        recorder.add(
          'dispatch',
          'allocated per request',
          'KB',
          each(dispatch, value => value.allocated / count / 1e3),
        );
        if (parse) {
          recorder.add(
            'validation',
            'JSON.parse, for scale',
            'us',
            each(parse, value => value.wall / count),
          );
        }
      }
    } finally {
      servers.before.stop();
      servers.after.stop();
    }
  }
  return recorder.rows();
}

/** Work counts, sizes and allocations. They barely depend on the machine, so CI can hold them to a limit. */
export async function measureStable(projects: Sides<string>, processes: number): Promise<Row[]> {
  const recorder = new Recorder();
  const count = (JSON.parse(fs.readFileSync(path.join(projects.before, 'requests.json'), 'utf8')) as BenchRequest[]).length;
  for (let pair = 0; pair < processes; pair++) {
    recorder.pair = pair;
    const result = await measureSides(pair, async side => {
      const server = await Server.start(projects[side], 'dispatch');
      try {
        const boot = await server.call('boot');
        const first = await server.call('first');
        // Compiled code allocates less than interpreted code, so let the compiler finish.
        for (let round = 0; round < 20; round++) {
          await server.call('validate');
          await server.call('dispatchAll');
        }
        return { boot, first, validate: await server.call('validate'), dispatch: await server.call('dispatchAll'), expressions: await server.call('countExpressions') };
      } finally {
        server.stop();
      }
    });
    recorder.add(
      'boot',
      'compiled routes file',
      'KB',
      each(result, value => value.boot.routesBytes / 1e3),
    );
    recorder.add(
      'boot',
      'heap held',
      'KB',
      each(result, value => value.boot.heap / 1e3),
    );
    recorder.add(
      'first request',
      'heap held after',
      'KB',
      each(result, value => value.first.heap / 1e3),
    );
    recorder.add(
      'validation',
      'allocated per request',
      'KB',
      each(result, value => value.validate.allocated / count / 1e3),
    );
    recorder.add(
      'dispatch',
      'allocated per request',
      'KB',
      each(result, value => value.dispatch.allocated / count / 1e3),
    );
    recorder.add(
      'dispatch',
      'expressions per request',
      'count',
      each(result, value => value.expressions / count),
    );
  }
  return recorder.rows();
}

const agent = new http.Agent({ keepAlive: true, maxSockets: 8 });

function send(port: number, { method, url, headers }: BenchRequest, body: string | undefined) {
  return new Promise<number>((resolve, reject) => {
    const begin = performance.now();
    const request = http.request(
      { agent, port, host: '127.0.0.1', method, path: url, headers: body === undefined ? headers : { ...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
      response => {
        response.resume();
        response.on('end', () => (response.statusCode! < 400 ? resolve((performance.now() - begin) * 1000) : reject(new Error(`${method} ${url} answered ${response.statusCode}`))));
      },
    );
    request.on('error', reject);
    request.end(body);
  });
}

/** Real HTTP over loopback with eight connections. Both servers are up, and take short turns under the same load. */
export async function measureHttp(projects: Sides<string>, { processes, rounds, warmup, block }: { processes: number; rounds: number; warmup: number; block: number }): Promise<Row[]> {
  const recorder = new Recorder();
  const requests = JSON.parse(fs.readFileSync(path.join(projects.before, 'requests.json'), 'utf8')) as BenchRequest[];
  const bodies = requests.map(request => (request.body === undefined ? undefined : JSON.stringify(request.body)));
  for (let pair = 0; pair < processes; pair++) {
    recorder.pair = pair;
    const servers = await measureSides(pair, side => Server.start(projects[side], 'http'));
    try {
      const ports = await measureSides(pair, side => servers[side].call('listen'));
      // A step that shares no factor with the length visits every route, in an order that mixes them.
      let step = Math.floor(requests.length * 0.618);
      while (greatestCommonDivisor(step, requests.length) !== 1) {
        step++;
      }
      for (let round = -warmup; round < rounds; round++) {
        const result = await measureSides(round, async side => {
          const before = await servers[side].call('usage');
          const begin = performance.now();
          let position = (round + warmup) * block;
          const end = position + block;
          const latencies: number[] = [];
          await Promise.all(
            Array.from({ length: 8 }, async () => {
              while (position < end) {
                const index = (position++ * step) % requests.length;
                latencies.push(await send(ports[side], requests[index], bodies[index]));
              }
            }),
          );
          const wall = performance.now() - begin;
          const after = await servers[side].call('usage');
          return { latencies, throughput: (block / wall) * 1000, cpu: (after.cpu - before.cpu) / block, allocated: (after.allocated - before.allocated) / block / 1e3 };
        });
        if (round < 0) {
          continue;
        }
        const latencies = { before: result.before.latencies, after: result.after.latencies };
        for (const [name, q] of [
          ['p50', 0.5],
          ['p95', 0.95],
          ['p99', 0.99],
        ] as const) {
          recorder.add('HTTP', `latency ${name}`, 'us', latencies, values => quantile(values, q));
        }
        recorder.add(
          'HTTP',
          'throughput',
          'requests/s',
          each(result, value => value.throughput),
        );
        recorder.add(
          'HTTP',
          'CPU per request',
          'us',
          each(result, value => value.cpu),
        );
        recorder.add(
          'HTTP',
          'allocated per request',
          'KB',
          each(result, value => value.allocated),
        );
      }
    } finally {
      servers.before.stop();
      servers.after.stop();
    }
  }
  return recorder.rows();
}

const greatestCommonDivisor = (a: number, b: number): number => (b === 0 ? a : greatestCommonDivisor(b, a % b));

const format = (value: number) => (value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2));
const percent = (ratio: number) => `${ratio >= 1 ? '+' : ''}${((ratio - 1) * 100).toFixed(1)}%`;

export function printRows(rows: readonly Row[], names: Sides<string>) {
  const cells = [
    ['Area', 'Metric', 'Unit', names.before, names.after, 'Change', '95% interval'],
    ...rows.map(row => [row.area, row.metric, row.unit, format(row.before), format(row.after), percent(row.ratio), `${percent(row.low)} to ${percent(row.high)}`]),
  ];
  const widths = cells[0].map((_, column) => Math.max(...cells.map(row => row[column].length)));
  cells.forEach((row, index) => {
    console.log(`| ${row.map((cell, column) => (column < 3 ? cell.padEnd(widths[column]) : cell.padStart(widths[column]))).join(' | ')} |`);
    if (index === 0) {
      console.log(`| ${widths.map((width, column) => (column < 3 ? '-'.repeat(width) : `${'-'.repeat(width - 1)}:`)).join(' | ')} |`);
    }
  });
}
