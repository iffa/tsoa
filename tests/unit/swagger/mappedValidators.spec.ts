import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { DefaultRouteGenerator } from '@iffa/tsoa-cli/routeGeneration/defaultRouteGenerator';
import { SpecGenerator31 } from '@iffa/tsoa-cli/swagger/specGenerator31';
import { FieldErrors, Swagger, ValidationService } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import 'mocha';
import { getDefaultExtendedOptions } from '../../fixtures/defaultOptions';

const generate = (strict: boolean) => {
  const metadata = new MetadataGenerator('./fixtures/controllers/mappedValidatorsController.ts', { strict }).Generate();
  const spec = new SpecGenerator31(metadata, { ...getDefaultExtendedOptions(), specVersion: 3.1 }).GetSpec();
  // The written spec has no undefined keys.
  const schemas = (JSON.parse(JSON.stringify(spec)) as typeof spec).components.schemas!;
  const follow = (schema: Swagger.Schema31): Swagger.Schema31 => (schema.$ref ? follow(schemas[schema.$ref.replace('#/components/schemas/', '')]) : schema);
  const read = (path: string) => {
    const { description: _, ...schema } = path.split('.').reduce((parent, name) => follow(parent.properties![name]), schemas.MappedValidators);
    return schema;
  };
  return { metadata, read };
};

describe('Validators of aliases inside mapped types', () => {
  const { metadata, read } = generate(true);

  const text = { $ref: '#/components/schemas/ShortText' };
  const whole = { $ref: '#/components/schemas/WholeNumber' };
  const orNull = (schema: object) => ({ anyOf: [schema, { type: 'null' }] });
  const arrayOf = (items: object) => ({ type: 'array', items });
  const arrayOrNull = (items: object) => ({ type: ['array', 'null'], items });
  const pair = { type: 'array', minItems: 2, maxItems: 2, items: false };
  const stringOrNull = { type: ['string', 'null'] };
  const numberOrNull = { type: ['number', 'null'], format: 'double' };

  const cases: Array<[description: string, path: string, expected: object]> = [
    ['an array whose elements get a null', 'nullableArray', arrayOf(orNull(text))],
    ['a tuple whose elements get a null', 'nullableTuple', { ...pair, prefixItems: [orNull(text), orNull(whole)] }],
    ['a property that gets a null', 'nullableObject.text', orNull(text)],
    ['an array property that gets a null', 'nullableObject.texts', arrayOrNull(text)],
    ['a property of an object literal', 'nullableLiteral.text', orNull(text)],
    ['a property that becomes an array', 'listed.text', arrayOrNull(text)],
    ['a property that becomes required', 'present.text', orNull(text)],
    ['a property that goes through infer', 'inferred.text', { type: 'string', minLength: 3 }],
    ['a property that gets a type parameter', 'orDefault.text', { type: 'string', minLength: 3 }],
    ['a tuple that spreads another one', 'spreadTuple', { ...pair, minItems: 0, prefixItems: [{ type: 'number', format: 'double' }, text] }],
    ['a tuple with an element after a rest element', 'openTuple', { type: 'array', prefixItems: [text], minItems: 2, items: { anyOf: [{ type: 'string' }, { type: 'number', format: 'double' }] } }],
    ['a union of arrays', 'union', { anyOf: [arrayOf(text), arrayOf(whole)] }],
    ['an array of a type parameter', 'generic.partialArray', arrayOf(text)],
    ['an array of a type parameter that gets a null', 'generic.nullableArray', arrayOf(orNull(text))],
    ['a tuple of a type parameter', 'generic.partialTuple', { ...pair, minItems: 0, prefixItems: [text, { type: 'number', format: 'double' }] }],
    ['a property of a generic model', 'generic.nullableEntry.value', orNull(text)],
    ['an array property of a generic model', 'generic.partialEntry.values', arrayOf(text)],
  ];
  for (const [description, path, expected] of cases) {
    it(`keeps them for ${description}`, () => {
      expect(read(path)).to.deep.equal(expected);
    });
  }

  it('keeps them for a constructor property', () => {
    expect(read('classParameter.text')).to.deep.equal({ type: 'string', minLength: 3 });
  });

  const others: Array<[description: string, path: string, expected: object]> = [
    ['a property that another mapping gave a new type', 'otherType.text', numberOrNull],
    ['a union where one member has no rules', 'sameElement', arrayOf({ type: 'string' })],
    ['a union of generic models where one has no rules', 'sameEntry.value', stringOrNull],
    ['a property replaced by the mapping', 'replaced.text', { type: 'string' }],
    ['an element replaced by the mapping', 'replacedElement', arrayOf({ type: 'string' })],
    ['a property replaced by an inner mapping', 'replacedFirst.text', stringOrNull],
    ['an element that can be any string', 'widened', arrayOf({ type: 'string' })],
    ['a model with the same name as one with rules', 'sameNameWithoutRules.text', stringOrNull],
    ['a property that comes from another object', 'otherObject.text', stringOrNull],
    ['elements that come from another array', 'otherSource', arrayOf(stringOrNull)],
    ['a union member the checker computes', 'conditionalMember', { anyOf: [arrayOf(orNull(text)), arrayOf(numberOrNull)] }],
  ];
  for (const [description, path, expected] of others) {
    it(`does not add them to ${description}`, () => {
      expect(read(path)).to.deep.equal(expected);
    });
  }

  it('keeps them without strictNullChecks, where the checker has no null', () => {
    const loose = generate(false);
    expect(loose.read('nullableArray')).to.deep.equal(arrayOf(text));
    expect(loose.read('listed.text')).to.deep.equal(arrayOf({ type: 'string' }));
  });

  it('rejects request values that break the rules', () => {
    const config = { bodyCoercion: false, noImplicitAdditionalProperties: 'ignore' as const };
    const models = new DefaultRouteGenerator(metadata, { entryFile: '', routesDir: '.', ...config }).buildModels();
    const model = models.MappedValidators;
    if (model.dataType !== 'refObject') {
      throw new Error('MappedValidators should be a refObject');
    }
    const errors: FieldErrors = {};
    const service = new ValidationService(models, config);
    const values = { nullableArray: ['a', null, 'abc'], union: ['a'], otherEntry: { value: 1.5 } };
    for (const [name, value] of Object.entries(values)) {
      service.ValidateParam(model.properties[name], value, name, errors, true);
    }
    expect(errors).to.have.all.keys('nullableArray.$0', 'union');
  });
});
