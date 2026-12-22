import * as fs from 'node:fs';
import * as path from 'node:path';
import { seeded } from '../tests/utils/random.ts';

export interface BenchRequest {
  method: string;
  url: string;
  body?: unknown;
  headers?: Record<string, string>;
}

const primitives = ['string', 'number', 'boolean', 'Date'] as const;

/**
 * Writes a TypeScript project whose controllers, services and models have the shapes that cost a large
 * API its time: inferred service results, mapped and picked types, nested arrays, tagged and plain
 * unions, intersections, recursion, and routes that share long path prefixes.
 */
export function writeSyntheticApi(directory: string, { controllers, seed }: { controllers: number; seed: number }) {
  const random = seeded(seed);
  const requests: BenchRequest[] = [];
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(directory, file)), { recursive: true });
    fs.writeFileSync(path.join(directory, file), text);
  };

  const sample: Record<(typeof primitives)[number], () => unknown> = {
    string: () => `text-${random.int(1e6).toString(36)}`,
    number: () => random.int(10000) / 4,
    boolean: () => random.chance(0.5),
    Date: () => new Date(1.7e12 + random.int(1e10)).toISOString(),
  };

  for (let index = 0; index < controllers; index++) {
    const fields = Array.from({ length: 6 + random.int(10) }, (_, field) => ({ name: `field${field}`, type: random.pick(primitives), optional: random.chance(0.3) }));
    const declared = fields.map(field => `  /** Value ${field.name} of entity ${index}. */\n  ${field.name}${field.optional ? '?' : ''}: ${field.type};`).join('\n');
    const itemSample = () => Object.fromEntries(fields.filter(field => !field.optional || random.chance(0.5)).map(field => [field.name, sample[field.type]()]));
    const previous = index > 0 ? random.int(index) : undefined;

    write(
      `src/area${index % 20}/entity${index}.models.ts`,
      `${previous === undefined ? '' : `import type { Entity${previous} } from '../area${previous % 20}/entity${previous}.models';\n`}
export type Kind${index} = 'one' | 'two' | 'three' | 'four';

export interface Entity${index} {
  /**
   * @isInt
   * @minimum 1
   */
  id: number;
  kind: Kind${index};
  /** @minLength 1 @maxLength 200 */
  label: string;
${declared}
}

export interface CircleShape${index} { shape: 'circle'; radius: number }
export interface BoxShape${index} { shape: 'box'; width: number; height: number; note: string | null }
export type Shape${index} = CircleShape${index} | BoxShape${index};

export interface Tree${index} { name: string; children: Tree${index}[] }

export type EntityPatch${index} = Partial<Pick<Entity${index}, 'label' | 'kind' | 'field0' | 'field1'>>;

export interface EntityInput${index} {
  items: Array<Omit<Entity${index}, 'id'>>;
  shapes: Shape${index}[];
  scope: { all: true } | { ids: number[] };
  audit: { by: string } & { reason?: string; at: Date };
  tree?: Tree${index};
  patch: EntityPatch${index};
  labels: Record<string, string>;
}
${previous === undefined ? '' : `\nexport interface Related${index} { entity: Entity${index}; previous: Pick<Entity${previous}, 'id' | 'kind' | 'label'> | null }\n`}`,
    );

    write(
      `src/area${index % 20}/entity${index}.service.ts`,
      `import type { Entity${index}, EntityInput${index}, Kind${index} } from './entity${index}.models';
${previous === undefined ? '' : `import { summarize${previous} } from '../area${previous % 20}/entity${previous}.service';\n`}
const rows: Entity${index}[] = [];

export const summarize${index} = (entity: Entity${index}) => ({ id: entity.id, title: entity.label.toUpperCase(), isFirst: entity.kind === 'one', tags: entity.label.split(' ').map((text, position) => ({ text, position })) });

export async function list${index}(filter: { kind?: Kind${index}; limit: number }) {
  const found = rows.filter(row => !filter.kind || row.kind === filter.kind).slice(0, filter.limit);
  return { total: found.length, items: found.map(row => ({ ...summarize${index}(row), kind: row.kind, updatedAt: new Date(0) })) };
}

export async function detail${index}(id: number) {
  const row = rows.find(candidate => candidate.id === id);
  if (!row) return null;
  const { label, ...rest } = row;
  return { ...rest, title: label, summary: summarize${index}(row)${previous === undefined ? '' : `, related: [] as Array<ReturnType<typeof summarize${previous}>>`} };
}

export async function save${index}(input: EntityInput${index}) {
  return { saved: input.items.length, shapes: input.shapes.map(shape => shape.shape), scoped: 'all' in input.scope };
}
`,
    );

    const base = index % 3 === 0 ? `entities${index}` : `regions/{regionId}/nodes/{nodeId}/entities${index}`;
    const shared = index % 3 === 0 ? '' : '@Path() regionId: string, @Path() nodeId: string, ';
    write(
      `src/area${index % 20}/entity${index}.controller.ts`,
      `import { Body, Controller, Delete, Get, Middlewares, Patch, Path, Post, Query, Route, SuccessResponse, Tags } from '@iffa/tsoa-runtime';
import { passThrough } from '../middleware';
import type { Entity${index}, EntityInput${index}, EntityPatch${index}, Kind${index} } from './entity${index}.models';
import { detail${index}, list${index}, save${index} } from './entity${index}.service';

@Route('${base}')
@Tags('Area ${index % 20}')
export class Entity${index}Controller extends Controller {
  /** Lists entities. */
  @Get()
  @Middlewares(passThrough)
  public async list${index}(${shared}@Query() limit: number, @Query() kind?: Kind${index}) {
    return list${index}({ kind, limit });
  }

  @Get('{id}')
  @Middlewares(passThrough)
  public async detail${index}(${shared}@Path() id: number) {
    return (await detail${index}(id)) ?? { missing: true as const };
  }

  @Get('{id}/history')
  public async history${index}(${shared}@Path() id: number, @Query() from?: Date): Promise<Entity${index}[]> {
    return [];
  }

  @SuccessResponse(201, 'Created')
  @Post()
  @Middlewares(passThrough)
  public async create${index}(${shared}@Body() body: EntityInput${index}) {
    return save${index}(body);
  }

  @Patch('{id}')
  public async update${index}(${shared}@Path() id: number, @Body() body: EntityPatch${index}): Promise<{ ok: boolean }> {
    return { ok: true };
  }

  @Delete('{id}')
  public async remove${index}(${shared}@Path() id: number): Promise<void> {}
}
`,
    );

    const url = `/${base.replace('{regionId}', `region-${random.int(100)}`).replace('{nodeId}', `node-${random.int(100)}`)}`;
    const entity = () => ({ kind: random.pick(['one', 'two', 'three', 'four']), label: `label ${random.int(1000)}`, ...itemSample() });
    const tree = (depth: number): unknown => ({ name: `level ${depth}`, children: depth > 0 ? [tree(depth - 1), tree(depth - 1)] : [] });
    const { kind, label, field0, field1 } = entity() as Record<string, unknown>;
    requests.push(
      { method: 'GET', url: `${url}?limit=20&kind=two` },
      { method: 'GET', url: `${url}/${1 + random.int(1000)}` },
      { method: 'GET', url: `${url}/${1 + random.int(1000)}/history?from=2026-01-01T00:00:00.000Z` },
      {
        method: 'POST',
        url,
        body: {
          items: Array.from({ length: 1 + random.int(12) }, entity),
          shapes: Array.from({ length: random.int(8) }, () =>
            random.chance(0.5) ? { shape: 'circle', radius: 2.5 } : { shape: 'box', width: 3, height: 4, note: random.chance(0.5) ? null : 'note' },
          ),
          scope: random.chance(0.5) ? { all: true } : { ids: [1, 2, 3] },
          audit: { by: 'someone', at: '2026-01-01T00:00:00.000Z' },
          ...(random.chance(0.5) && { tree: tree(2) }),
          patch: { label: 'patched' },
          labels: { first: 'a', second: 'b' },
        },
      },
      { method: 'PATCH', url: `${url}/${1 + random.int(1000)}`, body: { kind, label, ...(field0 !== undefined && { field0 }), ...(field1 !== undefined && { field1 }) } },
      { method: 'DELETE', url: `${url}/${1 + random.int(1000)}` },
    );
  }

  write('src/middleware.ts', `import type { RequestHandler } from 'express';\n\nexport const passThrough: RequestHandler = (_request, _response, next) => next();\n`);
  write(
    'tsconfig.json',
    JSON.stringify({ compilerOptions: { target: 'ESNext', module: 'Preserve', strict: true, skipLibCheck: true, experimentalDecorators: true, noEmit: true, types: ['node'] } }, null, 2),
  );
  write('package.json', JSON.stringify({ name: 'synthetic-api', version: '1.0.0', private: true, type: 'module' }));
  write(
    'tsoa.json',
    JSON.stringify(
      {
        noImplicitAdditionalProperties: 'silently-remove-extras',
        controllerPathGlobs: ['src/**/*.controller.ts'],
        spec: { outputDirectory: 'src', specFileBaseName: 'openapi', specVersion: 3.1 },
        routes: { routesDir: 'src' },
      },
      null,
      2,
    ),
  );
  write('requests.json', JSON.stringify(requests));
  return requests.length;
}
