import type { TsoaRoute } from '@iffa/tsoa-runtime';
import type { Random } from '../utils/random.ts';

type Schema = TsoaRoute.PropertySchema;

const literals = ['one', 'two', '3', 3, 0, true, false, null, ''];
const names = ['id', 'name', 'type', 'kind', 'value', 'items', 'a.b', 'constructor'];

/** Random models of every kind a routes file can hold. They refer to each other, so many are recursive. */
export function createModels(random: Random): TsoaRoute.Models {
  const references = Array.from({ length: 12 }, (_, index) => `Model${index}`);

  const some = <T>(items: readonly T[], most: number) => [...new Set(Array.from({ length: 1 + random.int(most) }, () => random.pick(items)))];

  const properties = (depth: number, tag?: Schema) => ({
    ...(tag && { type: tag }),
    ...Object.fromEntries(
      some(names, 5)
        .filter(name => !tag || name !== 'type')
        .map(name => [name, { ...schema(depth + 1), ...(random.chance(0.6) && { required: true }) }]),
    ),
  });

  const additionalProperties = (depth: number) => random.pick([undefined, false, false, true, () => schema(depth + 1)]);
  const extras = (depth: number) => {
    const picked = additionalProperties(depth);
    return typeof picked === 'function' ? picked() : picked;
  };

  const literalObject = (depth: number, tag?: Schema): Schema => ({ dataType: 'nestedObjectLiteral', nestedProperties: properties(depth, tag), additionalProperties: extras(depth) });

  const schema = (depth: number): Schema => {
    switch (random.int(depth > 3 ? 7 : 15)) {
      case 0:
        return {
          dataType: 'string',
          ...(random.chance(0.4) && {
            validators: random.pick([
              { minLength: { value: 2 } },
              { maxLength: { value: 5 } },
              { pattern: { value: '^[a-z]+$', errorMsg: 'letters only' } },
              { minLength: { value: 1 }, isString: { errorMsg: 'text, please' } },
            ]),
          }),
        };
      case 1:
        return {
          dataType: random.pick(['integer', 'long', 'float', 'double'] as const),
          ...(random.chance(0.4) && {
            validators: random.pick([
              { minimum: { value: 1 } },
              { maximum: { value: 100 } },
              { exclusiveMinimum: { value: 0 }, exclusiveMaximum: { value: 10 } },
              { minimum: { value: 1, errorMsg: 'too small' } },
            ]),
          }),
        };
      case 2:
        return { dataType: 'boolean', ...(random.chance(0.2) && { default: random.chance(0.5) }) };
      case 3:
        return { dataType: random.pick(['date', 'datetime'] as const), ...(random.chance(0.3) && { validators: { minDate: { value: '2021-01-01' } } }) };
      case 4:
        return { dataType: 'enum', enums: some(literals, 3) };
      case 5:
        return { dataType: random.pick(['any', 'undefined', 'buffer', 'never'] as const) };
      case 6:
      case 7:
        return { ref: random.pick(references) };
      case 8:
        return { dataType: 'array', array: schema(depth + 1), ...(random.chance(0.4) && { validators: random.pick([{ minItems: { value: 1 } }, { maxItems: { value: 2 } }, { uniqueItems: {} }]) }) };
      case 9: {
        const items = Array.from({ length: 1 + random.int(3) }, () => schema(depth + 1));
        return { dataType: 'tuple', tuple: { items, ...(random.chance(0.3) && { minItems: random.int(items.length + 1) }), ...(random.chance(0.3) && { rest: schema(depth + 1) }) } };
      }
      case 10:
        return literalObject(depth);
      case 11:
        return { dataType: 'intersection', subSchemas: Array.from({ length: 2 + random.int(2) }, () => (random.chance(0.5) ? { ref: random.pick(references) } : literalObject(depth))) };
      case 12:
        // Tagged, so the validator can pick the member without trying each.
        return { dataType: 'union', subSchemas: ['one', 'two', 'three'].map(tag => literalObject(depth, { dataType: 'enum', enums: [tag], required: true })) };
      default:
        return { dataType: 'union', subSchemas: Array.from({ length: 2 + random.int(3) }, () => schema(depth + 1)) };
    }
  };

  return Object.fromEntries(
    references.map((name): [string, TsoaRoute.ModelSchema] => {
      if (random.chance(0.15)) {
        return [
          name,
          {
            dataType: 'refEnum',
            enums: random.pick([
              ['one', 'two'],
              [1, 2, 3],
              ['1', 2],
            ]),
          },
        ];
      }
      return [name, random.chance(0.35) ? { dataType: 'refAlias', type: schema(1) } : { dataType: 'refObject', properties: properties(1), additionalProperties: extras(1) }];
    }),
  );
}
