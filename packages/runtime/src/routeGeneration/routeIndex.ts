import type { Application, Router } from 'express';

/** The number of the last lookup that found a layer, or ALWAYS for a path the index can't hold. */
const ALWAYS = -1;
const foundBy = Symbol('foundBy');

/** The part of Express's route layers this reads. `match` runs the route's regular expression. */
interface Layer {
  route?: { path: unknown };
  match: (this: Layer, path: string) => unknown;
  [foundBy]?: number;
}

interface PathNode {
  literals?: Map<string, PathNode>;
  parameter?: PathNode;
  /** Layers whose path ends here. */
  layers?: Layer[];
}

/** Text without pattern syntax, and a parameter that fills its whole segment. */
const literalSegment = /^[^:*{}()[\]\\?+!%\u0080-\uffff]*$/;
const parameterSegment = /^:\w+$/;

const layersOf = (router: Application | Router): Layer[] | undefined => {
  const { stack } = ('router' in router ? router.router : router) as { stack?: unknown };
  return Array.isArray(stack) ? (stack as Layer[]) : undefined;
};

/** A path's segments, or undefined when Express can match it to something that differs from them. */
const segmentsOf = (path: unknown): string[] | undefined => {
  const segments = typeof path === 'string' ? path.replace(/\/$/, '').split('/') : [''];
  // The root path also matches `//`.
  return segments.at(-1) !== '' && segments.every(segment => literalSegment.test(segment) || parameterSegment.test(segment)) ? segments : undefined;
};

function buildIndex(layers: readonly Layer[]): PathNode {
  const root: PathNode = {};
  for (const layer of layers) {
    const segments = segmentsOf(layer.route?.path);
    if (!segments) {
      layer[foundBy] = ALWAYS;
      continue;
    }
    let node = root;
    for (const segment of segments) {
      if (segment.startsWith(':')) {
        node = node.parameter ??= {};
      } else {
        // Express ignores case unless told otherwise. Its expression still checks the exact text.
        const key = segment.toLowerCase();
        const literals = (node.literals ??= new Map());
        const next = literals.get(key) ?? {};
        literals.set(key, next);
        node = next;
      }
    }
    (node.layers ??= []).push(layer);
  }
  return root;
}

/**
 * Express finds a route by running the regular expression of every route registered before it. This lets the
 * routes on a router skip theirs when the path's segments can't match. Every layer stays where Express put it
 * and still decides its own match, so order, methods, parameters and errors are Express's.
 */
export function indexRoutes(router: Application | Router): void {
  const layers = (layersOf(router) ?? []).filter(layer => layer.route && !Object.hasOwn(layer, 'match'));
  const match = layers[0]?.match;
  if (typeof match !== 'function') {
    return;
  }

  let root: PathNode | undefined;
  let lookup = 0;
  let lookedUp: string | undefined;

  const visit = (node: PathNode, path: string, start: number) => {
    if (start > path.length) {
      for (const layer of node.layers ?? []) {
        layer[foundBy] = lookup;
      }
      return;
    }
    const slash = path.indexOf('/', start);
    const end = slash === -1 ? path.length : slash;
    const literal = node.literals?.get(path.slice(start, end));
    if (literal) {
      visit(literal, path, end + 1);
    }
    if (node.parameter) {
      visit(node.parameter, path, end + 1);
    }
  };

  const matchFound: Layer['match'] = function (path) {
    if (path !== lookedUp) {
      root ??= buildIndex(layers);
      lookedUp = path;
      lookup++;
      const trimmed = path.endsWith('/') ? path.slice(0, -1) : path;
      visit(root, /[A-Z]/.test(trimmed) ? trimmed.toLowerCase() : trimmed, 0);
    }
    const found = this[foundBy];
    return (found === lookup || found === ALWAYS) && match.call(this, path);
  };
  for (const layer of layers) {
    layer[foundBy] = 0;
    layer.match = matchFound;
  }
}
