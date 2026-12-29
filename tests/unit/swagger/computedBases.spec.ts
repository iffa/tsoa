import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { SpecGenerator3 } from '@iffa/tsoa-cli/swagger/specGenerator3';
import { Swagger } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import 'mocha';
import { getDefaultExtendedOptions } from '../../fixtures/defaultOptions';

describe('Bases computed by an expression', () => {
  const generate = (controller: string, strict = true) => {
    const metadata = new MetadataGenerator(`./fixtures/controllers/${controller}.ts`, { strict }).Generate();
    return JSON.parse(JSON.stringify(new SpecGenerator3(metadata, getDefaultExtendedOptions()).GetSpec().components.schemas)) as Record<string, Swagger.Schema3>;
  };
  let schemas: Record<string, Swagger.Schema3>;

  before(() => {
    schemas = generate('computedBasesController');
  });

  const text = { type: 'string' };
  const address = { $ref: '#/components/schemas/Address' };
  const mixinProperties = {
    base: text,
    nested: address,
    createdAt: { type: 'string', description: 'When it was made', minLength: 10 },
    note: text,
    revision: { type: 'number', format: 'double', default: 1 },
    own: text,
  };
  const mixinRequired = ['base', 'nested', 'createdAt', 'own'];

  const cases: Array<[description: string, model: string, properties: Record<string, object>, required: string[]]> = [
    ['a mixin call', 'ExtendsMixin', mixinProperties, mixinRequired],
    ['a constant that holds a mixin class', 'ExtendsMixinConstant', mixinProperties, mixinRequired],
    ['a call with type arguments', 'ExtendsGenericMixin', { value: { type: 'array', items: address }, own: text }, ['value', 'own']],
    ['a constant that shares its name with an interface', 'ExtendsNamedConstant', mixinProperties, mixinRequired],
    ['a type with a symbol key', 'ExtendsSymbolKeyed', { key: text, own: text }, ['key', 'own']],
    ['a class that extends a mixin call', 'ExtendsIndirectly', { ...mixinProperties, last: text }, [...mixinRequired, 'last']],
  ];

  for (const [description, model, properties, required] of cases) {
    it(`inherits from ${description}`, () => {
      expect(schemas[model].properties).to.deep.equal(properties);
      expect(schemas[model].required).to.have.members(required);
    });
  }

  for (const strict of [true, false]) {
    it(`keeps null in an inherited type (strict=${strict})`, () => {
      expect(generate('computedBasesController', strict).ExtendsNullable.properties!.value).to.deep.equal({ type: 'string', nullable: true });
    });
  }

  it('rejects a base whose properties are unknown', () => {
    expect(() => generate('untypedBaseController')).to.throw("Could not determine the properties of the base class 'Untyped'.");
  });
});
