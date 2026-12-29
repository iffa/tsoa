import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { SpecGenerator3 } from '@iffa/tsoa-cli/swagger/specGenerator3';
import { Swagger } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import 'mocha';
import { getDefaultExtendedOptions } from '../../fixtures/defaultOptions';

describe('Bases written as a property access', () => {
  let schemas: Record<string, Swagger.Schema3>;

  before(() => {
    const metadata = new MetadataGenerator('./fixtures/controllers/namespacedBasesController.ts', { strict: true }).Generate();
    schemas = new SpecGenerator3(metadata, getDefaultExtendedOptions()).GetSpec().components.schemas as Record<string, Swagger.Schema3>;
  });

  const text = { type: 'string' };
  const number = { type: 'number', format: 'double' };
  const cases: Array<[description: string, model: string, inherited: Record<string, object>]> = [
    ['an interface in a namespace', 'ExtendsInterface', { base: text }],
    ['an interface in a nested namespace', 'ExtendsNested', { inner: number }],
    ['a generic interface', 'ExtendsGeneric', { base: number }],
    ['a generic interface with a forwarded argument', 'ForwardsArgument_boolean_', { base: { type: 'boolean' } }],
    ['several interfaces', 'ExtendsSeveral', { base: text, inner: number }],
    ['a class', 'ExtendsClass', { base: text }],
    ['an interface from a namespace import', 'ExtendsImported', { imported: text }],
    ['a generic interface from a namespace import', 'ExtendsImportedGeneric', { base: { $ref: '#/components/schemas/Base' } }],
    ['a nested namespace from a namespace import', 'ExtendsImportedNested', { inner: { type: 'boolean' } }],
    ['a generic class from a namespace import', 'ExtendsImportedClass', { base: number }],
  ];

  for (const [description, model, inherited] of cases) {
    it(`inherits from ${description}`, () => {
      const schema = JSON.parse(JSON.stringify(schemas[model])) as Swagger.Schema3;
      expect(schema.properties).to.deep.equal({ ...inherited, own: text });
      expect(schema.required).to.have.members([...Object.keys(inherited), 'own']);
    });
  }
});
