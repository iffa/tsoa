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

  it('keeps requests apart when their handlers continue asynchronously', async () => {
    const createRouter = () => {
      const router = express.Router();
      for (const path of ['/:type/:id', '/users/:id', '/:type/new', '/orders/:id', '/users/new', '/:type/:id']) {
        router.get(path, (request, _response, next) => {
          (request as unknown as { trace: unknown[] }).trace.push([path, { ...request.params }]);
          setImmediate(() => next());
        });
      }
      return router;
    };
    const send = (router: Router, url: string) =>
      new Promise<unknown[]>(resolve => {
        const trace: unknown[] = [];
        router({ method: 'GET', url, trace } as unknown as Request, {} as Response, () => resolve(trace));
      });
    const urls = ['/users/new', '/orders/1', '/users/2', '/orders/new', '/users/new/', '/other/3', '/none'];

    const plain = createRouter();
    const expected: unknown[] = [];
    for (const url of urls) {
      expected.push(await send(plain, url));
    }
    const indexed = createRouter();
    indexRoutes(indexed);

    expect(await Promise.all(urls.map(url => send(indexed, url)))).to.deep.equal(expected);
  });

  describe('when the layers of a router are not as expected', () => {
    type Match = (this: object, path: string) => unknown;
    interface TestLayer {
      match: Match;
    }

    const createRouter = () => {
      const router = express.Router();
      for (const path of ['/users/:id', '/users/new', '/:type/new']) {
        router.get(path, (request, _response, next) => {
          (request as unknown as { trace: string[] }).trace.push(path);
          next();
        });
      }
      const layers = router.stack as unknown as TestLayer[];
      // A prototype of its own, so that a test can change `match` without changing it for every router.
      const prototype = Object.create(Object.getPrototypeOf(layers[0]) as object) as TestLayer;
      layers.forEach(layer => Object.setPrototypeOf(layer, prototype));
      return { router, layers, prototype, match: prototype.match };
    };
    const reached = (router: Router, url: string) => {
      const trace: string[] = [];
      router({ method: 'GET', url, trace } as unknown as Request, {} as Response, () => undefined);
      return trace;
    };

    const changes: Record<string, (router: ReturnType<typeof createRouter>) => void> = {
      'match takes more than a path': ({ prototype, match }) => {
        prototype.match = function (path) {
          return match.call(this, path);
        };
        Object.defineProperty(prototype.match, 'length', { value: 2 });
      },
      'match also accepts longer paths': ({ prototype, match }) => {
        prototype.match = function (path) {
          return match.call(this, path) || match.call(this, path.replace(/\/[^/]*$/, ''));
        };
      },
      'match throws': ({ prototype }) => {
        prototype.match = function (path) {
          throw new Error(path);
        };
      },
      'match belongs to each layer': ({ layers, match }) => layers.forEach(layer => (layer.match = match)),
      'layers are frozen': ({ layers }) => layers.forEach(layer => Object.freeze(layer)),
    };
    for (const [name, change] of Object.entries(changes)) {
      it(`leaves the router to Express if ${name}`, () => {
        const plain = createRouter();
        const indexed = createRouter();
        change(plain);
        change(indexed);
        const before = indexed.layers.map(layer => Object.getOwnPropertyDescriptor(layer, 'match'));
        indexRoutes(indexed.router);

        expect(indexed.layers.map(layer => Object.getOwnPropertyDescriptor(layer, 'match'))).to.deep.equal(before);
        for (const url of ['/users/new', '/users/new/x', '/none']) {
          expect(reached(indexed.router, url), url).to.deep.equal(reached(plain.router, url));
        }
      });
    }

    it('matches copies of a layer like Express', () => {
      const { router, layers } = createRouter();
      indexRoutes(router);
      const copies = express.Router();
      (copies.stack as unknown as TestLayer[]).push(...layers.map(layer => Object.assign(Object.create(Object.getPrototypeOf(layer) as object) as TestLayer, layer)));

      expect(reached(copies, '/users/new')).to.deep.equal(['/users/:id', '/users/new', '/:type/new']);
    });

    it('uses a match that is replaced later for every route', () => {
      const { router, prototype, match } = createRouter();
      indexRoutes(router);
      reached(router, '/USERS/NEW');
      prototype.match = function (path) {
        return match.call(this, path.replace('/v1', ''));
      };

      expect(reached(router, '/v1/users/new')).to.deep.equal(['/users/:id', '/users/new', '/:type/new']);
    });
  });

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
    runs = 0;
    router({ method: 'GET', url: `/items${count - 1}/1` } as Request, response as Response, () => undefined);

    expect(runs).to.equal(1);
  });
});
