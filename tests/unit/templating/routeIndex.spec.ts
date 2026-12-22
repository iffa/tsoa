import { indexRoutes } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import 'mocha';
import { seeded, type Random } from '../../utils/random';

const literals = ['users', 'Users', 'user', 'a.b', 'a-b', '$x', 'new', 'x y', 'ä'];
const segments = [':id', ':other', ':id.json', 'v:id', '*rest', '{opt}', '{:opt}', ''];
const methods = ['get', 'post', 'head', 'options', 'all'] as const;

const randomRoute = (random: Random) =>
  random.chance(0.03)
    ? random.pick([/^\/users\/(\d+)$/, ['/users', '/:id/new'], '/', '//', '/users//'])
    : Array.from({ length: 1 + random.int(4) }, () => `/${random.chance(0.6) ? random.pick(literals) : random.pick(segments)}`).join('') + (random.chance(0.1) ? '/' : '');

const randomPath = (random: Random) => {
  const segment = () => random.pick([...literals, 'USERS', '12', '%20', '%', '%zz', '%2F', 'user%73', 'x.json', 'v1', '', '__proto__', 'constructor', '\u212a']);
  const path = Array.from({ length: random.int(5) }, () => `/${segment()}`).join('');
  return `${path || '/'}${random.chance(0.2) ? '/' : ''}${random.chance(0.1) ? '?a=/b' : ''}`;
};

/** Builds the same random router for the same seed, and reports what every request reaches. */
function createRouter(seed: number, indexed: boolean) {
  const random = seeded(seed);
  const options = { strict: random.chance(0.2), caseSensitive: random.chance(0.2), mergeParams: random.chance(0.5) };
  const trace: unknown[] = [];

  const handler = (name: string) => {
    const action = random.pick(['next', 'next', 'route', 'router', 'end', 'end', 'error', 'rewrite']);
    return (request: Request, _response: Response, next: NextFunction) => {
      trace.push([name, request.method, request.url, request.baseUrl, { ...request.params }, String((request.route as { path: unknown } | undefined)?.path)]);
      if (action === 'end') {
        return;
      }
      if (action === 'rewrite' && !trace.some(entry => entry === 'rewritten')) {
        trace.push('rewritten');
        request.url = '/users/new';
      }
      next(action === 'error' ? new Error(name) : action === 'route' || action === 'router' ? action : undefined);
    };
  };

  const fill = (router: Router, name: string, depth: number) => {
    router.param('id', (_request, _response, next, value) => {
      trace.push([name, 'param', value]);
      next();
    });
    const count = 1 + random.int(12);
    for (let index = 0; index < count; index++) {
      const id = `${name}.${index}`;
      const kind = random.next();
      if (kind < 0.1) {
        router.use(handler(id));
      } else if (kind < 0.2 && depth < 2) {
        router.use(random.pick(['/', '/users', '/:id']), fill(express.Router(options), id, depth + 1));
      } else {
        router[random.pick(methods)](randomRoute(random) as string, handler(id), handler(`${id}b`));
      }
    }
    router.use((error: Error, _request: Request, _response: Response, next: NextFunction) => {
      trace.push([name, 'error', error.message]);
      next(error);
    });
    if (indexed) {
      indexRoutes(router);
    }
    return router;
  };
  const router = fill(express.Router(options), 'root', 0);

  return (method: string, url: string) => {
    trace.length = 0;
    const response = { setHeader: (name: string, value: string) => trace.push([name, value]), end: (body: string) => trace.push(['end', String(body)]) };
    router({ method, url } as Request, response as unknown as Response, (error?: unknown) => trace.push(['done', error instanceof Error ? error.message : error]));
    return JSON.stringify(trace);
  };
}

describe('Route index', () => {
  it('reaches the same handlers as Express, with the same parameters and errors', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const plain = createRouter(seed, false);
      const indexed = createRouter(seed, true);
      const random = seeded(seed + 1e6);
      for (let index = 0; index < 60; index++) {
        const method = random.pick(['GET', 'POST', 'HEAD', 'OPTIONS', 'DELETE']);
        const url = randomPath(random);
        expect(indexed(method, url), `seed ${seed}, ${method} ${url}`).to.equal(plain(method, url));
      }
    }
  }).timeout(60_000);

  it('runs only the expressions of routes whose segments match', () => {
    const router = express.Router();
    const count = 500;
    for (let index = 0; index < count; index++) {
      router.get(`/items${index}/:id`, (_request, response) => void response.end());
    }
    let runs = 0;
    const layers = router.stack as unknown as Array<{ matchers: Array<(path: string) => unknown> }>;
    for (const layer of layers) {
      layer.matchers = layer.matchers.map(match => path => {
        runs++;
        return match(path);
      });
    }
    const response: unknown = { end: () => undefined };
    indexRoutes(router);
    router({ method: 'GET', url: `/items${count - 1}/1` } as Request, response as Response, () => undefined);

    expect(runs).to.equal(1);
  });
});
