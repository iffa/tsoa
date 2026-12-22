import type { TsoaRoute } from '@iffa/tsoa-runtime';
import type { Random } from '../utils/random.ts';

type Schema = TsoaRoute.PropertySchema;

/** Strings that validators treat differently from what they look like. */
const hostileStrings = [
  '',
  ' ',
  '0',
  '-0',
  '1e3',
  '.5',
  'e3',
  '-',
  '+',
  '1.',
  '0x10',
  'NaN',
  'Infinity',
  'true',
  'TRUE',
  'false',
  'null',
  'undefined',
  '__proto__',
  'constructor',
  '2021-W22-3',
  '2021-02-30',
  '2021-06-01',
  '2021-06-01T00:00:00Z',
  '9007199254740993',
  '1e400',
  'ä',
  '\u0000',
  '👋',
  '[object Object]',
  'a'.repeat(300),
];

const hostileNumbers = [0, -0, 1, -1, 0.1, 1.5, NaN, Infinity, -Infinity, 1e21, 1e-7, Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 2, -2147483649, 5e-324, 1.7976931348623157e308];

type Validators = NonNullable<Schema['validators']>;

const numberOf = (validator: Validators[keyof Validators], fallback: number) => Number(validator?.value ?? fallback);

const isPlainObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype;

/** Generates values from the schemas that a routes file holds. Every choice comes from the seed, unions included. */
export class ValueGenerator {
  private readonly models: TsoaRoute.Models;
  private readonly random: Random;
  private made = 0;

  constructor(models: TsoaRoute.Models, random: Random) {
    this.models = models;
    this.random = random;
  }

  /** A value the schema should accept. Patterns are guesses, so callers check the result. */
  valid(schema: Schema, depth = 0): unknown {
    const { random } = this;
    // A model that requires itself has no valid value.
    if (depth > 12 || this.made++ > 200) {
      return null;
    }
    if (schema.default !== undefined && random.chance(0.3)) {
      return structuredClone(schema.default);
    }
    if (schema.ref) {
      const model = this.models[schema.ref];
      if (model.dataType === 'refEnum') {
        return random.pick(model.enums);
      }
      return model.dataType === 'refAlias'
        ? this.valid({ ...model.type, validators: { ...schema.validators, ...model.type.validators } }, depth + 1)
        : this.object(model.properties, model.additionalProperties, depth);
    }
    const validators = schema.validators ?? {};
    switch (schema.dataType) {
      case 'string':
        return this.string(validators);
      case 'boolean':
        return random.chance(0.5);
      case 'integer':
      case 'long':
        return Math.round(this.number(validators, 1));
      case 'float':
      case 'double':
        return this.number(validators, random.chance(0.5) ? 1 : 0.25);
      case 'enum':
        return random.pick(schema.enums ?? [undefined]);
      case 'date':
        return new Date(1.6e12 + random.int(2e11)).toISOString().slice(0, 10);
      case 'datetime':
        return new Date(1.6e12 + random.int(2e11)).toISOString();
      case 'buffer':
        return 'aGVsbG8=';
      case 'array': {
        const minimum = numberOf(validators.minItems, 0);
        const length = Math.min(minimum + (depth > 5 ? 0 : random.int(depth > 2 ? 3 : 6)), numberOf(validators.maxItems, Infinity));
        return Array.from({ length }, () => this.valid(schema.array!, depth + 1));
      }
      case 'tuple':
        return [...schema.tuple!.items, ...(schema.tuple!.rest ? [schema.tuple!.rest] : [])].map(item => this.valid(item, depth + 1));
      case 'nestedObjectLiteral':
        return this.object(schema.nestedProperties ?? {}, schema.additionalProperties, depth);
      case 'union': {
        const members = depth > 6 ? schema.subSchemas!.slice(-1) : schema.subSchemas!;
        const value = this.valid(random.pick(members), depth + 1);
        // Properties of two members at once, so more than one can match and the validator has to choose.
        const other = random.chance(0.25) ? this.valid(random.pick(members), depth + 1) : undefined;
        return isPlainObject(value) && isPlainObject(other) ? { ...value, ...other } : value;
      }
      case 'intersection':
        return Object.assign({}, ...schema.subSchemas!.map(member => this.valid(member, depth + 1)));
      case 'undefined':
      case 'never':
        return undefined;
      default:
        return random.pick([{ any: 'thing' }, 'text', 3, null]);
    }
  }

  /** A valid value with one to three things wrong, somewhere inside. */
  almost(schema: Schema): unknown {
    let value = this.valid(schema);
    for (let left = 1 + this.random.int(3); left > 0; left--) {
      value = this.damage(value, 0);
    }
    return value;
  }

  /** Anything at all. Can be cyclic, share references, or carry own `__proto__` keys and unusual objects. */
  hostile(depth = 0): unknown {
    const { random } = this;
    const kind = random.int(depth > 3 ? 7 : 13);
    switch (kind) {
      case 0:
        return undefined;
      case 1:
        return null;
      case 2:
        return random.chance(0.5);
      case 3:
      case 4:
        return random.pick(hostileStrings);
      case 5:
        return random.pick(hostileNumbers);
      case 6:
        return random.pick([
          () => new Date(NaN),
          () => new Date(0),
          () => Buffer.alloc(2, 'a'),
          () => /x/g,
          () => Object.create(null) as object,
          () => new Map([[1, 2]]),
          () => 10n,
          () => ({ type: 'Buffer', data: [1, 2, 256] }),
        ])();
      case 7:
      case 8:
        return Array.from({ length: random.int(5) }, () => this.hostile(depth + 1));
      case 9: {
        const cyclic: Record<string, unknown> = { value: this.hostile(depth + 1) };
        cyclic.self = cyclic;
        cyclic.list = [cyclic];
        return cyclic;
      }
      case 10:
        return this.withPrototypeKey({ value: this.hostile(depth + 1) });
      default:
        return Object.fromEntries(Array.from({ length: random.int(5) }, () => [random.pick(['id', 'name', 'type', 'kind', 'value', 'toString', 'hasOwnProperty', '0', '']), this.hostile(depth + 1)]));
    }
  }

  private withPrototypeKey(value: object) {
    return Object.defineProperty(value, '__proto__', { value: this.random.pick([{ polluted: true }, 'text', null, 1]), enumerable: true, configurable: true, writable: true });
  }

  private damage(value: unknown, depth: number): unknown {
    const { random } = this;
    const isContainer = Array.isArray(value) || isPlainObject(value);
    if (isContainer && !random.chance(0.15 + depth * 0.05)) {
      const keys = Object.keys(value).filter(key => key !== '__proto__');
      if (Array.isArray(value)) {
        if (value.length > 0 && !random.chance(0.15)) {
          const index = random.int(value.length);
          value[index] = this.damage(value[index], depth + 1);
        } else {
          value.push(this.hostile(2));
        }
        return value;
      }
      const record = value;
      const key = random.pick(keys);
      switch (random.int(7)) {
        case 0:
          delete record[key];
          return record;
        case 1:
          record[`extra${random.int(3)}`] = this.hostile(2);
          return record;
        case 2:
          return this.withPrototypeKey(record);
        case 3:
          if (key !== undefined) {
            record[key] = record;
          }
          return record;
        default:
          if (key !== undefined) {
            record[key] = this.damage(record[key], depth + 1);
          }
          return record;
      }
    }
    switch (random.int(5)) {
      case 0:
        return typeof value === 'object' ? 'text' : String(value);
      case 1:
        return [value];
      case 2:
        return typeof value === 'number' ? value * -1000.5 : typeof value === 'string' ? value.repeat(2) : null;
      default:
        return this.hostile(2);
    }
  }

  private object(properties: Record<string, Schema>, additional: boolean | Schema | undefined, depth: number) {
    const value: Record<string, unknown> = {};
    for (const [key, property] of Object.entries(properties)) {
      if (!property.required && this.random.chance(depth > 4 ? 0.9 : 0.4)) {
        continue;
      }
      const child = this.valid(property, depth + 1);
      if (child !== undefined || this.random.chance(0.05)) {
        value[key] = child;
      }
    }
    if (typeof additional === 'object') {
      for (let index = this.random.int(4); index > 0; index--) {
        value[`key${index}`] = this.valid(additional, depth + 1);
      }
    }
    return value;
  }

  private string({ minLength, maxLength, pattern }: Validators) {
    const { random } = this;
    if (pattern?.value) {
      const expression = new RegExp(String(pattern.value));
      const candidates = [
        'a',
        'abc',
        'ABC',
        '1',
        '12',
        '123',
        '1234',
        '12345',
        '00:00',
        '12:30',
        '12:30:00',
        '2026-01-01',
        '2026-01',
        '#aabbcc',
        'a@b.fi',
        '+358401234567',
        'https://a.fi',
        'abc-def',
        'abcdefgh',
        'FI',
        'EUR',
        '0123456789abcdef0123456789abcdef',
        '123e4567-e89b-42d3-a456-426614174000',
        '-1',
        '1.50',
      ];
      const matching = candidates.filter(candidate => expression.test(candidate));
      if (matching.length > 0) {
        return random.pick(matching);
      }
    }
    const minimum = numberOf(minLength, 0);
    const length = Math.min(Math.max(minimum, random.chance(0.05) ? 0 : 3 + random.int(20)), numberOf(maxLength, Infinity));
    return Array.from({ length }, () => 'abcdefghij klmnoä'[random.int(17)]).join('');
  }

  private number({ minimum, maximum, exclusiveMinimum, exclusiveMaximum }: Validators, step: number) {
    const low = numberOf(minimum, exclusiveMinimum ? numberOf(exclusiveMinimum, 0) + step : 0);
    const high = numberOf(maximum, exclusiveMaximum ? numberOf(exclusiveMaximum, 0) - step : Math.max(low, 0) + 1000);
    return Math.min(high, low + this.random.int(Math.max(1, (high - low) / step + 1)) * step);
  }
}
