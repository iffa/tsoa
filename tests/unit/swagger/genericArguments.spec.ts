import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { SpecGenerator3 } from '@iffa/tsoa-cli/swagger/specGenerator3';
import { Swagger, Tsoa } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import 'mocha';
import { getDefaultExtendedOptions } from '../../fixtures/defaultOptions';

type Shape = string | { [property: string]: Shape };

const item = { id: 'string', count: 'number' };
const partialItem = { 'id?': 'string', 'count?': 'number' };

function setNative(value: string | undefined) {
  if (value === undefined) {
    delete process.env.TSOA_NATIVE;
  } else {
    process.env.TSOA_NATIVE = value;
  }
}

for (const native of [undefined, 'off']) {
  describe(`Generic type arguments with TSOA_NATIVE=${native ?? ''}`, () => {
    let metadata: Tsoa.Metadata;
    let spec: Swagger.Spec3;
    const previous = process.env.TSOA_NATIVE;

    after(() => {
      setNative(previous);
    });

    before(() => {
      setNative(native);
      metadata = new MetadataGenerator('./fixtures/controllers/genericArgumentsController.ts', { strict: true }).Generate();
      spec = new SpecGenerator3(metadata, getDefaultExtendedOptions()).GetSpec();
    });

    /** A schema with its references followed: `{ a: 'string[]' }`, with `?` after an optional name. */
    function shape(schema: Swagger.Schema3): Shape {
      if (schema.$ref) {
        return shape(spec.components.schemas![schema.$ref.replace('#/components/schemas/', '')] as Swagger.Schema3);
      }
      if (schema.type === 'array') {
        const items = shape(schema.items as Swagger.Schema3);
        return typeof items === 'string' ? `${items}[]` : { items };
      }
      if (schema.properties) {
        return Object.fromEntries(Object.entries(schema.properties).map(([name, property]) => [schema.required?.includes(name) ? name : `${name}?`, shape(property)]));
      }
      return String(schema.type);
    }

    const cases: Array<[description: string, path: string, expected: Shape]> = [
      ['a base parameter with the same name', 'SameName', { base: 'string[]', own: 'string' }],
      ['a base parameter with another name', 'OtherName', { base: 'string[]', own: 'string' }],
      ['two instantiations of a forwarded parameter', 'Forwarded', { text: { base: 'string', own: 'string' }, number: { base: 'number', own: 'number' } }],
      ['two levels of extends', 'Bottom', { top: 'string[][]', middle: 'string[]', bottom: 'string' }],
      ['swapped parameters', 'Swapped', { first: 'number', second: 'string', own: 'string' }],
      ['a class', 'DerivedClass', { base: 'string[]', own: 'string' }],
      ['an alias of an alias', 'ForwardingAlias', { base: 'string[]' }],
      ['an interface that extends an alias', 'ExtendsAlias', { base: 'string[]', own: 'string' }],
      ['a generic property', 'NestedArgument', { nested: { base: 'string[]' } }],
      ['a parameter default', 'DefaultArgument', { own: 'string', list: { base: 'string[]' } }],
      ['Partial<T> as a base argument', 'PartialBase', { base: partialItem, own: item }],
      ['Partial<T> as a property', 'PartialProperty', { partial: partialItem }],
      ['Omit of a generic base', 'OmitBase', { base: 'string[]', own: 'string' }],
      ['a model named like a type parameter', 'ModelNamedT', { 'list?': { items: { model: 'string' } } }],
      ['an indexed access of a generic', 'IndexedAccess', { indexed: 'string[]' }],
      ['an inherited toJSON', 'DerivedSerialized', { json: 'string[]' }],
      ['a class property typed by its initializer', 'InitializedClass', { 'list?': 'string[]' }],
      ['Partial<T> of a primitive', 'PartialPrimitive', { text: { partial: 'string' }, flag: { partial: 'boolean' } }],
      ['an inferred return type', 'InferredReturn', { items: { base: partialItem, own: item } }],
      ['Partial in a type the checker prints', 'Inferred', { 'box?': { base: partialItem } }],
    ];

    it('leaves the undefined of an optional property out of the model it refers to', () => {
      const model = metadata.referenceTypeMap.Partial_Stamp_ as Tsoa.RefAliasType;
      expect(model.type.dataType).to.equal('nestedObjectLiteral');
    });

    for (const [description, path, expected] of cases) {
      it(`resolves ${description}`, () => {
        const response = spec.paths[`/GenericArguments/${path}`].get!.responses['200'];
        expect(shape(response.content!['application/json'].schema as Swagger.Schema3)).to.deep.equal(expected);
      });
    }
  });
}
