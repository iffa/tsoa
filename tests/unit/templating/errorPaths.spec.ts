import { FieldErrors, TsoaRoute, ValidationService } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import 'mocha';

describe('Paths of validation errors', () => {
  const strings: TsoaRoute.PropertySchema = { dataType: 'array', array: { dataType: 'string' } };
  const record = (values: TsoaRoute.PropertySchema): TsoaRoute.PropertySchema => ({ dataType: 'nestedObjectLiteral', nestedProperties: {}, additionalProperties: values });
  const models: TsoaRoute.Models = {
    Lists: { dataType: 'refObject', properties: {}, additionalProperties: strings },
    Empty: { dataType: 'refObject', properties: {}, additionalProperties: false },
  };

  function validate(schema: TsoaRoute.PropertySchema, value: unknown, noImplicitAdditionalProperties: 'silently-remove-extras' | 'throw-on-extras' = 'silently-remove-extras') {
    const errors: FieldErrors = {};
    new ValidationService(models, { bodyCoercion: false, noImplicitAdditionalProperties }).ValidateParam(schema, value, 'body', errors, true);
    return errors;
  }

  const long = 'k'.repeat(600);

  for (const [kind, schema] of Object.entries({ record: record(strings), model: { ref: 'Lists' } })) {
    it(`shortens the path of an item in a ${kind} and keeps it unique`, () => {
      const items = [1, 1];
      const paths = Object.keys(validate(schema, { [`${long}a`]: items, [`${long}b`]: items })).filter(path => /\.\$\d+$/.test(path));

      expect(paths).to.have.length(4);
      expect(Math.max(...paths.map(path => path.length))).to.be.below(400);
      expect(paths[0]).to.match(/^body\.k+\.\.\.[\w-]+\.\$0$/);
    });
  }

  it('shortens the path of a property and keeps it unique', () => {
    const keys = ['a', 'b', '\ud800', '\ud801'].map(end => long + end);
    const value = Object.fromEntries(keys.map(key => [key, 1]));

    for (const errors of [validate(record({ dataType: 'string' }), value), validate({ ref: 'Empty' }, value, 'throw-on-extras')]) {
      const paths = Object.keys(errors);
      expect(paths).to.have.length(keys.length);
      expect(Math.max(...paths.map(path => path.length))).to.be.below(400);
    }
  });

  it('shortens the paths of nested values', () => {
    const depth = 200;
    let schema: TsoaRoute.PropertySchema = { dataType: 'string' };
    let value: unknown = 1;
    for (let level = 0; level < depth; level++) {
      schema = { dataType: 'nestedObjectLiteral', nestedProperties: { child: schema, id: { dataType: 'string', required: true } } };
      value = { child: value };
    }
    const paths = Object.keys(validate(schema, value));

    expect(paths).to.have.length(depth + 1);
    expect(Math.max(...paths.map(path => path.length))).to.be.below(1_000);
  });

  it('leaves a path of 500 characters as it is', () => {
    const key = 'k'.repeat(495);
    expect(validate(record(strings), { [key]: [1] })).to.have.keys(`body.${key}.$0`);
  });
});
