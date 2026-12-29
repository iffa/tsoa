import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { SpecGenerator31 } from '@iffa/tsoa-cli/swagger/specGenerator31';
import { Swagger } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import 'mocha';
import { getDefaultExtendedOptions } from '../../fixtures/defaultOptions';

describe('Mapped types over arrays and tuples', () => {
  let schemas: Record<string, Swagger.Schema31>;

  before(() => {
    const metadata = new MetadataGenerator('./fixtures/controllers/mappedArrayController.ts', { strict: true }).Generate();
    const spec = new SpecGenerator31(metadata, { ...getDefaultExtendedOptions(), specVersion: 3.1 }).GetSpec();
    // The written spec has no undefined keys.
    schemas = (JSON.parse(JSON.stringify(spec)) as typeof spec).components.schemas!;
  });

  const follow = (schema: Swagger.Schema31): Swagger.Schema31 => (schema.$ref ? follow(schemas[schema.$ref.replace('#/components/schemas/', '')]) : schema);
  const property = (name: string, parent = schemas.MappedArrays) => follow(parent.properties![name]);

  const string = { type: 'string' };
  const number = { type: 'number', format: 'double' };
  const strings = { type: 'array', items: string };
  const pair = { type: 'array', prefixItems: [string, number], minItems: 2, maxItems: 2, items: false };

  const cases: Array<[description: string, name: string, expected: object]> = [
    ['Partial', 'partial', strings],
    ['Required', 'required', strings],
    ['Readonly', 'readonly', strings],
    ['Partial of a readonly array', 'readonlySource', strings],
    ['a custom mapped type', 'nullable', { type: 'array', items: { type: ['string', 'null'] } }],
    ['Partial of an array of models', 'models', { type: 'array', items: { $ref: '#/components/schemas/MappedItem' } }],
    ['Readonly of a union of arrays', 'union', { anyOf: [strings, { type: 'array', items: number }] }],
    ['Partial of a tuple', 'partialTuple', { ...pair, minItems: 0 }],
    ['Required of a tuple', 'requiredTuple', pair],
    ['Readonly of a tuple', 'readonlyTuple', pair],
    ['a custom mapped type of a tuple', 'nullableTuple', { ...pair, prefixItems: [{ type: ['string', 'null'] }, { type: ['number', 'null'], format: 'double' }] }],
    ['Readonly of a tuple with a rest element', 'restTuple', { type: 'array', prefixItems: [string], minItems: 1, items: number }],
  ];

  for (const [description, name, expected] of cases) {
    it(`resolves ${description}`, () => {
      const { description: _, ...schema } = property(name);
      expect(schema).to.deep.equal(expected);
    });
  }

  it('resolves a mapped array as a generic argument', () => {
    expect(property('value', property('argument'))).to.deep.include(strings);
  });

  it('maps the elements of an array inside a recursive mapped type', () => {
    const items = property('items', property('deep'));
    expect(items.type).to.equal('array');
    const item = follow(items.items as Swagger.Schema31);
    expect(item.properties).to.deep.equal({ id: string });
    expect(item).to.not.have.property('required');
  });
});
