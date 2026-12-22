import * as fs from 'node:fs';
import * as http from 'node:http';
import { createRequire } from 'node:module';
import * as net from 'node:net';
import * as path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import * as v8 from 'node:v8';
import type { Express, Request, Response } from 'express';
import type { BenchRequest } from './synthetic.ts';

/** Runs one build of a compiled project, and measures it when the parent process asks. */
const [project, mode] = process.argv.slice(2);
const require = createRequire(path.join(project, 'package.json'));

type ValidatedArgsParameters = { args: object; request: Request; response: Response };
type Service = { getValidatedArgs: (this: Service, parameters: ValidatedArgsParameters) => unknown[] };
type Runtime = { ExpressTemplateService: { prototype: Service } };

const collect = () => {
  globalThis.gc?.();
  globalThis.gc?.();
};

/** V8 reports it since Node 24.10. */
const allocated = () => (v8.getHeapStatistics() as v8.HeapInfo & { total_allocated_bytes: number }).total_allocated_bytes;

const usage = () => {
  const { user, system } = process.cpuUsage();
  return { cpu: user + system, allocated: allocated() };
};

const express = require('express') as typeof import('express');
const runtime = (await import(pathToFileURL(path.join(project, 'node_modules/@iffa/tsoa-runtime/dist/index.js')).href)) as Runtime;
const requests = JSON.parse(fs.readFileSync(path.join(project, 'requests.json'), 'utf8')) as BenchRequest[];
const texts = requests.map(request => (request.body === undefined ? undefined : JSON.stringify(request.body)));

/** Live data of an application, which the garbage collector has to mark. */
const ballast = Array.from({ length: Number(process.env.BENCH_BALLAST_MB ?? 0) * 1e4 }, (_, index) => ({ index, text: `row ${index}`, next: {} }));

// Controllers load first, so boot measures the routes file and not the application's own code.
const source = fs.readFileSync(path.join(project, 'build/routes.js'), 'utf8');
for (const [, specifier] of source.matchAll(/^import \{ \w+ \} from ['"](\.[^'"]+)['"]/gm)) {
  await import(pathToFileURL(path.join(project, 'build', specifier)).href);
}
collect();
const heapBefore = process.memoryUsage();
const usageBefore = usage();
const start = performance.now();
const routes = (await import(pathToFileURL(path.join(project, 'build/routes.js')).href)) as { RegisterRoutes(app: Express): void };
const loaded = performance.now();
const app = express();
if (mode === 'http') {
  app.use(express.json({ limit: '10mb' }));
}
routes.RegisterRoutes(app);
const registered = performance.now();
const usageAfter = usage();
collect();
const heapAfter = process.memoryUsage();

const boot = {
  load: loaded - start,
  register: registered - loaded,
  total: registered - start,
  allocated: usageAfter.allocated - usageBefore.allocated,
  heap: heapAfter.heapUsed + heapAfter.external - heapBefore.heapUsed - heapBefore.external,
  routesBytes: Buffer.byteLength(source),
};

const socket = new net.Socket();

/** A request as Express sees it after the body parser, without the network. */
function createExchange(request: BenchRequest, body: unknown) {
  const incoming = new http.IncomingMessage(socket);
  incoming.method = request.method;
  incoming.url = request.url;
  incoming.headers = body === undefined ? { host: 'localhost', ...request.headers } : { host: 'localhost', ...request.headers, 'content-type': 'application/json', 'content-length': '1' };
  if (body !== undefined) {
    (incoming as http.IncomingMessage & { body: unknown }).body = body;
  }
  return { incoming, outgoing: new http.ServerResponse(incoming) };
}

const parse = (index: number): unknown => (texts[index] === undefined ? undefined : JSON.parse(texts[index]));

const dispatch = (index: number, body: unknown) =>
  new Promise<number>(resolve => {
    const { incoming, outgoing } = createExchange(requests[index], body);
    outgoing.end = (() => {
      resolve(outgoing.statusCode);
      return outgoing;
    }) as typeof outgoing.end;
    app(incoming as Request, outgoing as Response);
  });

const captured = new Map<number, { service: Service; parameters: ValidatedArgsParameters }>();

/** The first request to every route, and the arguments each route validates, for the validation runs. */
async function first() {
  const { prototype } = runtime.ExpressTemplateService;
  const { getValidatedArgs: original } = prototype;
  let current = 0;
  prototype.getValidatedArgs = function (parameters) {
    captured.set(current, { service: this, parameters });
    return original.call(this, parameters);
  };
  const times: number[] = [];
  const before = usage();
  for (current = 0; current < requests.length; current++) {
    const body = parse(current);
    const begin = performance.now();
    const status = await dispatch(current, body);
    times.push((performance.now() - begin) * 1000);
    if (status >= 400) {
      throw new Error(`${requests[current].method} ${requests[current].url} answered ${status}`);
    }
  }
  const after = usage();
  prototype.getValidatedArgs = original;
  collect();
  const heap = process.memoryUsage();
  return { times, cpu: after.cpu - before.cpu, allocated: after.allocated - before.allocated, heap: heap.heapUsed + heap.external - heapBefore.heapUsed - heapBefore.external };
}

const time = (run: () => void) => {
  const before = usage();
  const begin = performance.now();
  run();
  const wall = (performance.now() - begin) * 1000;
  return { wall, allocated: allocated() - before.allocated };
};

/** Validates every request's arguments once, with bodies that no earlier run has touched. */
function validate() {
  const work = [...captured].map(([index, { service, parameters }]) => {
    const { args, request, response } = parameters;
    // Validation reads these off the request and writes into the body.
    const copy = Object.assign(Object.create(request) as Request, { body: parse(index) });
    return { service, args, request: Object.defineProperty(copy, 'query', { value: { ...request.query } }), response };
  });
  return time(() => work.forEach(({ service, ...parameters }) => service.getValidatedArgs(parameters)));
}

const parseBodies = () => time(() => texts.forEach((_, index) => parse(index)));

/** Every request through Express, the generated route and an empty controller. */
async function dispatchAll() {
  const bodies = requests.map((_, index) => parse(index));
  const before = usage();
  const begin = performance.now();
  for (let index = 0; index < requests.length; index++) {
    await dispatch(index, bodies[index]);
  }
  const after = usage();
  return { wall: (performance.now() - begin) * 1000, cpu: after.cpu - before.cpu, allocated: after.allocated - before.allocated };
}

/** How many regular expressions one round of requests runs. The same on every machine. */
async function countExpressions() {
  const exec = Reflect.get<RegExp, 'exec'>(RegExp.prototype, 'exec');
  let count = 0;
  RegExp.prototype.exec = function (text) {
    count++;
    return exec.call(this, text);
  };
  try {
    await dispatchAll();
  } finally {
    RegExp.prototype.exec = exec;
  }
  return count;
}

function listen() {
  return new Promise<number>(resolve => {
    const server = http.createServer((request, response) => void app(request, response)).listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port));
  });
}

const commands = { boot: () => boot, ballast: () => ballast.length, first, validate, parseBodies, dispatchAll, countExpressions, listen, usage, collect: () => (collect(), true) };
export type Commands = typeof commands;

process.on('message', (message: { id: number; command: keyof Commands }) => {
  void Promise.resolve(commands[message.command]()).then(
    result => process.send?.({ id: message.id, result }),
    (error: Error) => process.send?.({ id: message.id, error: error.stack }),
  );
});
process.on('disconnect', () => process.exit());
process.send?.({ ready: true });
