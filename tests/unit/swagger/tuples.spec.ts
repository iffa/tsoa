import { ExtendedSpecConfig } from '@iffa/tsoa-cli/cli';
import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { DefaultRouteGenerator } from '@iffa/tsoa-cli/routeGeneration/defaultRouteGenerator';
import { SpecGenerator3 } from '@iffa/tsoa-cli/swagger/specGenerator3';
import { SpecGenerator31 } from '@iffa/tsoa-cli/swagger/specGenerator31';
import { FieldErrors, TsoaRoute, ValidationService } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import 'mocha';
import { getDefaultExtendedOptions } from '../../fixtures/defaultOptions';

describe('Tuples', () => {
  const metadata = new MetadataGenerator('./fixtures/controllers/tupleController.ts').Generate();
  const options: ExtendedSpecConfig = { ...getDefaultExtendedOptions(), specVersion: 3.1 };

  describe('OpenAPI 3.1', () => {
    const schemas = new SpecGenerator31(metadata, options).GetSpec().components.schemas!;
    const properties = schemas.TupleModel.properties!;

    it('requires only the elements before the first optional one', () => {
      expect(properties.optional).to.deep.include({ type: 'array', minItems: 1, maxItems: 2, items: false });
      expect(properties.namedOptional).to.deep.include({ type: 'array', minItems: 1, maxItems: 2, items: false });
      expect(properties.pair).to.deep.include({ minItems: 2, maxItems: 2 });
    });

    it('validates the items after the prefix against the rest type', () => {
      expect(properties.rest).to.deep.include({ prefixItems: [{ $ref: '#/components/schemas/Locale' }], minItems: 1, items: { $ref: '#/components/schemas/Locale' } });
      expect(properties.namedRest).to.deep.include({ prefixItems: [{ type: 'string' }], minItems: 1, items: { type: 'number', format: 'double' } });
      expect(properties.namedRest).to.not.have.property('maxItems');
    });

    const text = { $ref: '#/components/schemas/TupleText' };
    const string = { type: 'string' };
    const number = { type: 'number', format: 'double' };
    const boolean = { type: 'boolean' };
    const closed = (prefixItems: object[], minItems = prefixItems.length) => ({ type: 'array', prefixItems, minItems, maxItems: prefixItems.length, items: false });
    const spreads: Array<[description: string, name: string, expected: object]> = [
      ['a tuple before an element', 'first', closed([number, text])],
      ['a tuple after an element', 'last', closed([text, number])],
      ['a named tuple', 'named', closed([text, number])],
      ['a tuple that ends with an optional element', 'optionalLast', closed([boolean, string, number], 2)],
      ['an optional element before a required one', 'optionalFirst', closed([string, number, boolean])],
      ['a tuple with a rest element', 'openLast', { type: 'array', prefixItems: [boolean, string], minItems: 2, items: number }],
      ['an alias of an array', 'array', { type: 'array', prefixItems: [number], minItems: 1, items: text }],
      ['tuples that spread tuples', 'nested', closed([number, boolean, number])],
      ['a union of tuples', 'choice', { anyOf: [closed([number, boolean]), closed([text, number, boolean])] }],
      ['an element after a rest element', 'afterRest', { type: 'array', prefixItems: [boolean], minItems: 2, items: { anyOf: [text, number] } }],
      ['a tuple that ends with a required element', 'requiredAfterRest', { type: 'array', prefixItems: [boolean], minItems: 2, items: { anyOf: [string, number] } }],
      ['a rest element that comes first', 'onlyAfterRest', { type: 'array', minItems: 1, items: { anyOf: [string, number] } }],
    ];
    for (const [description, name, expected] of spreads) {
      it(`resolves ${description}`, () => {
        expect(JSON.parse(JSON.stringify(schemas.SpreadModel.properties![name]))).to.deep.equal(expected);
      });
    }

    it('resolves a spread type parameter', () => {
      expect(schemas['Appended_TupleHead_']).to.deep.include(closed([number, text]));
      // TypeScript doesn't require an element between two rest elements.
      expect(schemas['Around_string-Array.TupleOpenStart_']).to.deep.include({ minItems: 1, items: { anyOf: [string, boolean, number] } });
    });

    it('resolves a tuple that is spread inside itself', () => {
      const [item] = JSON.parse(JSON.stringify(schemas.TupleCycle.prefixItems)) as [{ properties: { next: object } }];
      expect(item.properties.next).to.deep.equal(closed([string, {}]));
    });

    it('names a generic instantiation after the order of its tuple elements', () => {
      expect(schemas['TupleBox__string.number__'].properties!.value).to.deep.include({ prefixItems: [{ type: 'string' }, { type: 'number', format: 'double' }] });
      expect(schemas['TupleBox__number.string__'].properties!.value).to.deep.include({ prefixItems: [{ type: 'number', format: 'double' }, { type: 'string' }] });
    });
  });

  it('is refused by OpenAPI 3.0', () => {
    expect(() => new SpecGenerator3(metadata, { ...options, specVersion: 3 }).GetSpec()).to.throw(/Tuple types are only supported in OpenAPI 3.1/);
  });

  describe('runtime validation', () => {
    const models = new DefaultRouteGenerator(metadata, { entryFile: '', routesDir: '', noImplicitAdditionalProperties: 'silently-remove-extras', bodyCoercion: false }).buildModels();
    const property = (name: string, modelName = 'TupleModel'): TsoaRoute.PropertySchema => {
      const model = models[modelName];
      if (model.dataType !== 'refObject') {
        throw new Error(`${modelName} should be a refObject`);
      }
      return model.properties[name];
    };
    const validate = (name: string, value: unknown, modelName?: string) => {
      const fieldErrors: FieldErrors = {};
      const result = new ValidationService(models, { noImplicitAdditionalProperties: 'silently-remove-extras', bodyCoercion: false }).ValidateParam(
        property(name, modelName),
        value,
        name,
        fieldErrors,
        true,
        'body.',
      );
      return { result, fieldErrors };
    };

    it('accepts a value of each tuple form', () => {
      expect(validate('pair', ['a', 1])).to.deep.equal({ result: ['a', 1], fieldErrors: {} });
      expect(validate('optional', ['a'])).to.deep.equal({ result: ['a'], fieldErrors: {} });
      expect(validate('rest', ['fi', 'en', 'fi'])).to.deep.equal({ result: ['fi', 'en', 'fi'], fieldErrors: {} });
      expect(validate('namedRest', ['a'])).to.deep.equal({ result: ['a'], fieldErrors: {} });
    });

    it('rejects a value shorter than the required elements', () => {
      expect(validate('pair', ['a']).fieldErrors).to.deep.equal({ 'body.pair': { message: 'minItems 2', value: ['a'] } });
      expect(validate('rest', []).fieldErrors['body.rest'].message).to.equal('minItems 1');
    });

    it('rejects extra items when there is no rest element', () => {
      expect(validate('optional', ['a', 1, 2]).fieldErrors['body.optional'].message).to.equal('maxItems 2');
    });

    it('validates the elements of a spread tuple at their own positions', () => {
      expect(validate('first', [1, 'abc'], 'SpreadModel')).to.deep.equal({ result: [1, 'abc'], fieldErrors: {} });
      expect(validate('first', [1, 'a'], 'SpreadModel').fieldErrors).to.have.all.keys('body.first.$1');
      expect(validate('afterRest', [true, 'abc', 'def', 1], 'SpreadModel').fieldErrors).to.deep.equal({});
      expect(validate('afterRest', [true], 'SpreadModel').fieldErrors['body.afterRest'].message).to.equal('minItems 2');
    });

    it('reports an invalid item under its index', () => {
      expect(validate('pair', [1, 'a']).fieldErrors).to.have.all.keys('body.pair.$0', 'body.pair.$1');
      expect(validate('rest', ['fi', 'sv']).fieldErrors).to.have.all.keys('body.rest.$1');
    });

    it('removes extras from object items', () => {
      expect(
        validate('nested', [
          { id: 1, extra: true },
          { id: 2, extra: true },
        ]).result,
      ).to.deep.equal([{ id: 1 }, { id: 2 }]);
    });

    it('rejects a non-array body value without coercion', () => {
      expect(validate('pair', 'a').fieldErrors['body.pair'].message).to.equal('invalid array');
    });
  });
});
