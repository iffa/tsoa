import { expect } from 'chai';
import 'mocha';
import { TsoaRoute, ValidateError, FieldErrors, ValidationService } from '@iffa/tsoa-runtime';
import { TypeAliasModel1, TypeAliasModel2 } from '../../fixtures/testModel';

it('ValidateError should be an instanceof ValidateError', () => {
  const validateError = new ValidateError({}, '');

  expect(validateError instanceof ValidateError).to.be.true;
  expect(validateError instanceof Error).to.be.true;
});

it('should allow additionalProperties (on a union) if noImplicitAdditionalProperties is set to silently-remove-extras', () => {
  // Arrange
  const refName = 'ExampleModel';
  const unionProperty: TsoaRoute.PropertySchema = {
    dataType: 'union',
    subSchemas: [{ ref: 'TypeAliasModel1' }, { ref: 'TypeAliasModel2' }],
    required: true,
  };
  const models: TsoaRoute.Models = {
    [refName]: {
      dataType: 'refObject',
      properties: {
        or: unionProperty,
      },
    },
    TypeAliasModel1: {
      dataType: 'refObject',
      properties: {
        value1: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
    TypeAliasModel2: {
      dataType: 'refObject',
      properties: {
        value2: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
  };
  const v = new ValidationService(models, {
    noImplicitAdditionalProperties: 'silently-remove-extras',
    bodyCoercion: true,
  });
  const errorDictionary: FieldErrors = {};
  const nameOfAdditionalProperty = 'I am the bad key name';
  const dataToValidate: TypeAliasModel1 = {
    value1: 'this is value 1',
  };
  dataToValidate[nameOfAdditionalProperty] = 'something extra';

  // Act
  const name = 'dataToValidate';
  const result = v.validateUnion('or', dataToValidate, errorDictionary, true, unionProperty, name + '.');

  // Assert
  expect(errorDictionary).to.deep.eq({});
  expect(result).to.eql({ value1: 'this is value 1' });
  if (result[nameOfAdditionalProperty]) {
    throw new Error(`dataToValidate.${nameOfAdditionalProperty} should have been removed because "silently-remove-extras" requires that excess properties be stripped.`);
  }
});

it('should throw if the data has additionalProperties (on a union) if noImplicitAdditionalProperties is set to throw-on-extras', () => {
  // Arrange
  const refName = 'ExampleModel';
  const unionPropertySchema: TsoaRoute.PropertySchema = {
    dataType: 'union',
    subSchemas: [{ ref: 'TypeAliasModel1' }, { ref: 'TypeAliasModel2' }],
    required: true,
  };
  const models: TsoaRoute.Models = {
    [refName]: {
      dataType: 'refObject',
      properties: {
        or: unionPropertySchema,
      },
    },
    TypeAliasModel1: {
      dataType: 'refObject',
      properties: {
        value1: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
    TypeAliasModel2: {
      dataType: 'refObject',
      properties: {
        value2: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
  };
  const v = new ValidationService(models, {
    noImplicitAdditionalProperties: 'throw-on-extras',
    bodyCoercion: true,
  });
  const errorDictionary: FieldErrors = {};
  const nameOfAdditionalProperty = 'I am the bad key name' as keyof TypeAliasModel1;
  const dataToValidate: TypeAliasModel1 = {
    value1: 'valueOne',
  };
  dataToValidate[nameOfAdditionalProperty] = 'something extra';

  // Act
  const name = 'dataToValidate';
  v.validateUnion('or', dataToValidate, errorDictionary, true, unionPropertySchema, name + '.');

  // Assert
  const errorKeys = Object.keys(errorDictionary);
  expect(errorKeys).to.have.lengthOf(1);
  const firstAndOnlyErrorKey = errorKeys[0];
  expect(errorDictionary[firstAndOnlyErrorKey].message).to.include(`Could not match the union against any of the items.`);
  expect(errorDictionary[firstAndOnlyErrorKey].message).to.include(nameOfAdditionalProperty);
  expect(errorDictionary[firstAndOnlyErrorKey].message).to.include(`is an excess property and therefore is not allowed`);
  if (!dataToValidate[nameOfAdditionalProperty]) {
    throw new Error(
      `dataToValidate.${nameOfAdditionalProperty} should have been there because .validateModel should NOT have removed it since it took the more severe option of producing an error instead.`,
    );
  }
});

it('should return null (not false) when validating null against a union of `boolean | null` (bodyCoercion enabled)', () => {
  const unionProperty: TsoaRoute.PropertySchema = {
    dataType: 'union',
    subSchemas: [{ dataType: 'boolean' }, { dataType: 'enum', enums: [null] }],
  };
  const v = new ValidationService({}, { noImplicitAdditionalProperties: 'ignore', bodyCoercion: true });
  const errors: FieldErrors = {};

  // Act
  const result = v.validateUnion('field', null, errors, true, unionProperty, '');

  // Assert
  expect(errors).to.deep.eq({});
  expect(result).to.equal(null);
});

it('should return null when validating null against a union of `null | boolean` (order reversed, regression guard)', () => {
  const unionProperty: TsoaRoute.PropertySchema = {
    dataType: 'union',
    subSchemas: [{ dataType: 'enum', enums: [null] }, { dataType: 'boolean' }],
  };
  const v = new ValidationService({}, { noImplicitAdditionalProperties: 'ignore', bodyCoercion: true });
  const errors: FieldErrors = {};

  const result = v.validateUnion('field', null, errors, true, unionProperty, '');

  expect(errors).to.deep.eq({});
  expect(result).to.equal(null);
});

it('should return true when validating true against a union of `boolean | null`', () => {
  const unionProperty: TsoaRoute.PropertySchema = {
    dataType: 'union',
    subSchemas: [{ dataType: 'boolean' }, { dataType: 'enum', enums: [null] }],
  };
  const v = new ValidationService({}, { noImplicitAdditionalProperties: 'ignore', bodyCoercion: true });
  const errors: FieldErrors = {};

  const result = v.validateUnion('field', true, errors, true, unionProperty, '');

  expect(errors).to.deep.eq({});
  expect(result).to.equal(true);
});

it('should return false when validating false against a union of `boolean | null`', () => {
  const unionProperty: TsoaRoute.PropertySchema = {
    dataType: 'union',
    subSchemas: [{ dataType: 'boolean' }, { dataType: 'enum', enums: [null] }],
  };
  const v = new ValidationService({}, { noImplicitAdditionalProperties: 'ignore', bodyCoercion: true });
  const errors: FieldErrors = {};

  const result = v.validateUnion('field', false, errors, true, unionProperty, '');

  expect(errors).to.deep.eq({});
  expect(result).to.equal(false);
});

it('should throw if the data has additionalProperties (on a intersection) if noImplicitAdditionalProperties is set to throw-on-extras', () => {
  // Arrange
  const refName = 'ExampleModel';
  const subSchemas: TsoaRoute.PropertySchema[] = [{ ref: 'TypeAliasModel1' }, { ref: 'TypeAliasModel2' }];
  const models: TsoaRoute.Models = {
    [refName]: {
      dataType: 'refObject',
      properties: {
        and: {
          dataType: 'intersection',
          subSchemas,
          required: true,
        },
      },
    },
    TypeAliasModel1: {
      dataType: 'refObject',
      properties: {
        value1: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
    TypeAliasModel2: {
      dataType: 'refObject',
      properties: {
        value2: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
  };
  const v = new ValidationService(models, {
    noImplicitAdditionalProperties: 'throw-on-extras',
    bodyCoercion: true,
  });
  const errorDictionary: FieldErrors = {};
  const nameOfAdditionalProperty = 'extraKeyName' as keyof (TypeAliasModel1 & TypeAliasModel2); // pretend this is fine
  const expectedErrorMsg = `Could not match intersection against any of the possible combinations: [["value1","value2"]]`;
  const dataToValidate: TypeAliasModel1 & TypeAliasModel2 = {
    value1: 'this is value 1',
    value2: 'this is value 2',
  };
  dataToValidate[nameOfAdditionalProperty] = 'something extra';

  // Act
  const name = 'dataToValidate';
  v.validateIntersection('and', dataToValidate, errorDictionary, true, subSchemas, name + '.');

  // Assert
  const errorKeys = Object.keys(errorDictionary);
  expect(errorKeys).to.have.lengthOf(1);
  const firstAndOnlyErrorKey = errorKeys[0];
  expect(errorDictionary[firstAndOnlyErrorKey].message).to.eq(expectedErrorMsg);
  if (!dataToValidate[nameOfAdditionalProperty]) {
    throw new Error(
      `dataToValidate.${nameOfAdditionalProperty} should have been there because .validateModel should NOT have removed it since it took the more severe option of producing an error instead.`,
    );
  }
});

it('should throw if the data has additionalProperties (on a nested Object) if noImplicitAdditionalProperties is set to throw-on-extras', () => {
  // Arrange
  const refName = 'ExampleModel';
  const models: TsoaRoute.RefObjectModels = {
    [refName]: {
      dataType: 'refObject',
      properties: {
        objLiteral: {
          dataType: 'nestedObjectLiteral',
          nestedProperties: {
            nested: {
              dataType: 'nestedObjectLiteral',
              nestedProperties: {
                additionals: {
                  dataType: 'nestedObjectLiteral',
                  nestedProperties: {},
                  additionalProperties: {
                    ref: 'TypeAliasModel1',
                  },
                },
                allNestedOptional: {
                  dataType: 'nestedObjectLiteral',
                  nestedProperties: {
                    two: {
                      dataType: 'string',
                    },
                    one: {
                      dataType: 'string',
                    },
                  },
                  required: true,
                },
                optional: {
                  dataType: 'double',
                },
                bool: {
                  dataType: 'boolean',
                  required: true,
                },
              },
            },
            name: { dataType: 'string', required: true },
          },
          required: true,
        },
      },
    },
    TypeAliasModel1: {
      dataType: 'refObject',
      properties: {
        value1: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
  };
  const v = new ValidationService(models, {
    noImplicitAdditionalProperties: 'throw-on-extras',
    bodyCoercion: true,
  });
  const errorDictionary: FieldErrors = {};
  const dataToValidate = {
    name: '',
    // extra
    extra: 123,
    nested: {
      bool: true,
      allNestedOptional: {
        // extra
        removed: '123',
      },
      additionals: {
        one: { value1: 'one' },
        two: { value1: 'two' },
      },
    },
  };

  // Act
  const result = v.validateNestedObjectLiteral('objLiteral', dataToValidate, errorDictionary, true, models[refName].properties.objLiteral.nestedProperties, false, refName + '.');

  // Assert
  expect(errorDictionary).to.deep.eq({
    'ExampleModel.objLiteral': {
      message: '"extra" is an excess property and therefore is not allowed',
      value: { extra: 123 },
    },
    'ExampleModel.objLiteral.nested.allNestedOptional': {
      message: '"removed" is an excess property and therefore is not allowed',
      value: { removed: '123' },
    },
  });
  expect(result).to.eql(undefined);
});

it('should not throw if the data has additionalProperties (on a intersection) if noImplicitAdditionalProperties is set to silently-remove-extras', () => {
  // Arrange
  const refName = 'ExampleModel';
  const subSchemas: TsoaRoute.PropertySchema[] = [{ ref: 'TypeAliasModel1' }, { ref: 'TypeAliasModel2' }];
  const models: TsoaRoute.Models = {
    [refName]: {
      dataType: 'refObject',
      properties: {
        and: {
          dataType: 'intersection',
          subSchemas,
          required: true,
        },
      },
    },
    TypeAliasModel1: {
      dataType: 'refObject',
      properties: {
        value1: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
    TypeAliasModel2: {
      dataType: 'refObject',
      properties: {
        value2: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
  };
  const v = new ValidationService(models, {
    noImplicitAdditionalProperties: 'silently-remove-extras',
    bodyCoercion: true,
  });
  const errorDictionary: FieldErrors = {};
  const nameOfAdditionalProperty = 'extraKeyName' as keyof (TypeAliasModel1 & TypeAliasModel2); // pretend this is fine
  const dataToValidate: TypeAliasModel1 & TypeAliasModel2 = {
    value1: 'this is value 1',
    value2: 'this is value 2',
  };
  dataToValidate[nameOfAdditionalProperty] = 'something extra';

  // Act
  const name = 'dataToValidate';
  const result = v.validateIntersection('and', dataToValidate, errorDictionary, true, subSchemas, name + '.');

  // Assert
  expect(errorDictionary).to.deep.eq({});
  if (result[nameOfAdditionalProperty]) {
    throw new Error(`dataToValidate.${nameOfAdditionalProperty} should have been removed because "silently-remove-extras" requires that excess properties be stripped.`);
  }
  expect(result).to.eql({
    value1: 'this is value 1',
    value2: 'this is value 2',
  });
});

it('should not throw if the data has additionalProperties (on a intersection) if noImplicitAdditionalProperties is set to ignore', () => {
  // Arrange
  const refName = 'ExampleModel';
  const subSchemas: TsoaRoute.PropertySchema[] = [{ ref: 'TypeAliasModel1' }, { ref: 'TypeAliasModel2' }];
  const models: TsoaRoute.Models = {
    [refName]: {
      dataType: 'refObject',
      properties: {
        and: {
          dataType: 'intersection',
          required: true,
          subSchemas,
        },
      },
    },
    TypeAliasModel1: {
      dataType: 'refObject',
      properties: {
        value1: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
    TypeAliasModel2: {
      dataType: 'refObject',
      properties: {
        value2: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
  };
  const v = new ValidationService(models, {
    noImplicitAdditionalProperties: 'ignore',
    bodyCoercion: true,
  });
  const errorDictionary: FieldErrors = {};
  const nameOfAdditionalProperty = 'extraKeyName' as keyof (TypeAliasModel1 & TypeAliasModel2); // pretend this is fine
  const dataToValidate: TypeAliasModel1 & TypeAliasModel2 = {
    value1: 'this is value 1',
    value2: 'this is value 2',
  };
  dataToValidate[nameOfAdditionalProperty] = 'something extra';

  // Act
  const name = 'dataToValidate';
  const result = v.validateIntersection('and', dataToValidate, errorDictionary, true, subSchemas, name + '.');

  // Assert
  expect(errorDictionary).to.deep.eq({});
  expect(result).to.eql({
    value1: 'this is value 1',
    value2: 'this is value 2',
    [nameOfAdditionalProperty]: 'something extra',
  });
});

it('should not throw if the data has additionalProperties (on a nested Object) if noImplicitAdditionalProperties is set to silently-remove-extras', () => {
  // Arrange
  const refName = 'ExampleModel';
  const models: TsoaRoute.RefObjectModels = {
    [refName]: {
      dataType: 'refObject',
      properties: {
        objLiteral: {
          dataType: 'nestedObjectLiteral',
          nestedProperties: {
            nested: {
              dataType: 'nestedObjectLiteral',
              nestedProperties: {
                additionals: {
                  dataType: 'nestedObjectLiteral',
                  nestedProperties: {},
                  additionalProperties: {
                    ref: 'TypeAliasModel1',
                  },
                },
                allNestedOptional: {
                  dataType: 'nestedObjectLiteral',
                  nestedProperties: {
                    two: { dataType: 'string' },
                    one: {
                      dataType: 'string',
                    },
                  },
                  required: true,
                },
                optional: { dataType: 'double' },
                bool: { dataType: 'boolean', required: true },
              },
            },
            name: { dataType: 'string', required: true },
          },
          required: true,
        },
      },
    },
    TypeAliasModel1: {
      dataType: 'refObject',
      properties: {
        value1: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
  };
  const v = new ValidationService(models, {
    noImplicitAdditionalProperties: 'silently-remove-extras',
    bodyCoercion: true,
  });
  const errorDictionary: FieldErrors = {};
  const dataToValidate = {
    name: '',
    // extra
    extra: 123,
    nested: {
      bool: true,
      allNestedOptional: {
        // extra
        removed: '123',
      },
      additionals: {
        one: { value1: 'one' },
        two: { value1: 'two' },
      },
    },
  };

  // Act
  const result = v.validateNestedObjectLiteral('objLiteral', dataToValidate, errorDictionary, true, models[refName].properties.objLiteral.nestedProperties, false, refName + '.');

  // Assert
  expect(errorDictionary).to.deep.eq({});
  expect(result).to.eql({
    name: '',
    nested: {
      bool: true,
      allNestedOptional: {},
      additionals: {
        one: { value1: 'one' },
        two: { value1: 'two' },
      },
    },
  });
});

it('should not throw if the data has additionalProperties (on a nested Object) if noImplicitAdditionalProperties is set to ignore', () => {
  // Arrange
  const refName = 'ExampleModel';
  const models: TsoaRoute.RefObjectModels = {
    [refName]: {
      dataType: 'refObject',
      properties: {
        objLiteral: {
          dataType: 'nestedObjectLiteral',
          nestedProperties: {
            nested: {
              dataType: 'nestedObjectLiteral',
              nestedProperties: {
                additionals: {
                  dataType: 'nestedObjectLiteral',
                  nestedProperties: {},
                  additionalProperties: {
                    ref: 'TypeAliasModel1',
                  },
                },
                allNestedOptional: {
                  dataType: 'nestedObjectLiteral',
                  nestedProperties: {
                    two: {
                      dataType: 'string',
                    },
                    one: {
                      dataType: 'string',
                    },
                  },
                  required: true,
                },
                optional: {
                  dataType: 'double',
                },
                bool: {
                  dataType: 'boolean',
                  required: true,
                },
              },
            },
            name: { dataType: 'string', required: true },
          },
          required: true,
        },
      },
    },
    TypeAliasModel1: {
      dataType: 'refObject',
      properties: {
        value1: { dataType: 'string', required: true },
      },
      additionalProperties: false,
    },
  };
  const v = new ValidationService(models, {
    noImplicitAdditionalProperties: 'ignore',
    bodyCoercion: true,
  });
  const errorDictionary: FieldErrors = {};
  const dataToValidate = {
    name: '',
    // extra
    extra: 123,
    nested: {
      bool: true,
      allNestedOptional: {
        // extra
        removed: '123',
      },
      additionals: {
        one: { value1: 'one' },
        two: { value1: 'two' },
      },
    },
  };

  // Act
  const result = v.validateNestedObjectLiteral('objLiteral', dataToValidate, errorDictionary, true, models[refName].properties.objLiteral.nestedProperties, false, refName + '.');

  // Assert
  expect(errorDictionary).to.deep.eq({});
  expect(result).to.eql({
    name: '',
    // extra
    extra: 123,
    nested: {
      bool: true,
      allNestedOptional: {
        // extra
        removed: '123',
      },
      additionals: {
        one: { value1: 'one' },
        two: { value1: 'two' },
      },
    },
  });
});

it('should throw if properties on nOl are missing', () => {
  const schema: { [name: string]: TsoaRoute.PropertySchema } = {
    country: { dataType: 'string', required: true },
    street: {
      dataType: 'nestedObjectLiteral',
      nestedProperties: {
        streetName: { dataType: 'string', required: true },
      },
      required: true,
      additionalProperties: true,
    },
  };

  const v = new ValidationService(
    {},
    {
      noImplicitAdditionalProperties: 'silently-remove-extras',
      bodyCoercion: true,
    },
  );

  const errors = {};

  v.validateNestedObjectLiteral('nested', {}, errors, true, schema, true, 'Model.');

  expect(Object.keys(errors).length).to.equal(2);

  expect(errors).to.deep.eq({
    'Model.nested.country': { message: "'country' is required", value: undefined },
    'Model.nested.street': { message: "'street' is required", value: undefined },
  });

  const nestedErrors = {};

  v.validateNestedObjectLiteral('nested', { street: {} }, nestedErrors, true, schema, true, 'Model.');

  expect(nestedErrors).to.deep.eq({
    'Model.nested.country': {
      message: "'country' is required",
      value: undefined,
    },
    'Model.nested.street.streetName': {
      message: "'streetName' is required",
      value: undefined,
    },
  });
});

it('should throw an Error', () => {
  expect(new ValidateError({}, '')).to.be.an.instanceof(Error);
});

describe('Request validation boundaries', () => {
  const service = new ValidationService({}, { bodyCoercion: false, noImplicitAdditionalProperties: 'silently-remove-extras' });

  it('rejects null booleans even when coercion is enabled', () => {
    const validator = new ValidationService({}, { bodyCoercion: true, noImplicitAdditionalProperties: 'silently-remove-extras' });
    const errors: FieldErrors = {};
    expect(validator.ValidateParam({ dataType: 'boolean', required: true }, null, 'enabled', errors, true)).to.equal(undefined);
    expect(errors.enabled.message).to.equal('invalid boolean value');
  });

  it('preserves literal types in strict JSON bodies and parses query literals', () => {
    const cases: Array<{ schema: TsoaRoute.PropertySchema; value: unknown; expected: unknown }> = [
      { schema: { dataType: 'enum', enums: [null] }, value: 'null', expected: null },
      { schema: { dataType: 'enum', enums: ['null'] }, value: null, expected: undefined },
      { schema: { dataType: 'enum', enums: [true] }, value: 'true', expected: true },
      { schema: { dataType: 'enum', enums: [1] }, value: '1', expected: 1 },
    ];
    for (const { schema, value, expected } of cases) {
      const bodyErrors: FieldErrors = {};
      service.ValidateParam(schema, value, 'value', bodyErrors, true);
      expect(bodyErrors).to.have.keys('value');
      const queryErrors: FieldErrors = {};
      expect(service.ValidateParam(schema, value, 'value', queryErrors, false)).to.equal(expected);
      expect(Object.keys(queryErrors)).to.have.length(expected === undefined ? 1 : 0);
    }
  });

  it('rejects scalar and numeric-string JSON inputs while parsing query values', () => {
    const errors: FieldErrors = {};
    service.ValidateParam({ dataType: 'double' }, '12', 'amount', errors, true);
    service.ValidateParam({ dataType: 'array', array: { dataType: 'double' } }, 12, 'amounts', errors, true);
    expect(errors).to.have.keys('amount', 'amounts');
    const queryErrors: FieldErrors = {};
    expect(service.ValidateParam({ dataType: 'double' }, '12', 'amount', queryErrors, false)).to.equal(12);
    expect(service.ValidateParam({ dataType: 'array', array: { dataType: 'double' } }, '12', 'amounts', queryErrors, false)).to.deep.equal([12]);
    expect(queryErrors).to.deep.equal({});
  });

  it('keeps nested properties when a wider untagged union member accepts them', () => {
    const member = (extra: boolean): TsoaRoute.PropertySchema => ({
      dataType: 'nestedObjectLiteral',
      nestedProperties: {
        details: {
          dataType: 'nestedObjectLiteral',
          nestedProperties: { name: { dataType: 'string' }, ...(extra ? { extra: { dataType: 'string' as const } } : {}) },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    });
    const errors: FieldErrors = {};
    const value = { details: { name: 'name', extra: 'keep' } };
    expect(service.ValidateParam({ dataType: 'union', subSchemas: [member(false), member(true)] }, value, 'body', errors, true)).to.deep.equal(value);
    expect(errors).to.deep.equal({});
  });

  it('validates the selected discriminated member and retains its error', () => {
    const errors: FieldErrors = {};
    const schema: TsoaRoute.PropertySchema = {
      dataType: 'union',
      subSchemas: [
        { dataType: 'nestedObjectLiteral', nestedProperties: { type: { dataType: 'enum', enums: ['user'], required: true }, id: { dataType: 'string', required: true } } },
        { dataType: 'nestedObjectLiteral', nestedProperties: { type: { dataType: 'enum', enums: ['guest'], required: true }, name: { dataType: 'string', required: true } } },
      ],
    };
    expect(service.ValidateParam(schema, { type: 'user', id: '123' }, 'body', errors, true)).to.deep.equal({ type: 'user', id: '123' });
    expect(errors).to.deep.equal({});
    service.ValidateParam(schema, { type: 'user' }, 'body', errors, true);
    expect(errors).to.deep.equal({ 'body.id': { message: "'id' is required", value: undefined } });
  });

  it('reports every invalid nested array element under its full path', () => {
    const errors: FieldErrors = {};
    const schema: TsoaRoute.PropertySchema = {
      dataType: 'nestedObjectLiteral',
      nestedProperties: {
        items: {
          dataType: 'array',
          array: { dataType: 'nestedObjectLiteral', nestedProperties: { prices: { dataType: 'array', array: { dataType: 'double' } } } },
        },
      },
    };
    service.ValidateParam(schema, { items: [{ prices: ['bad'] }, { prices: ['also bad'] }] }, 'body', errors, true);
    expect(errors).to.have.keys('body.items.$0.prices.$0', 'body.items.$1.prices.$0');
  });
});

it('should report the excess properties of a nested object, last one first', () => {
  const service = new ValidationService({}, { noImplicitAdditionalProperties: 'throw-on-extras', bodyCoercion: false });
  const errors: FieldErrors = {};

  service.ValidateParam({ dataType: 'nestedObjectLiteral', nestedProperties: {}, additionalProperties: false }, { a: 1, b: 2, c: 3 }, 'body', errors, true);

  expect(Object.entries(errors.body.value as object)).to.deep.equal([
    ['c', 3],
    ['b', 2],
    ['a', 1],
  ]);
});

it('should keep the errors of a failed union member apart from the value around it', () => {
  const service = new ValidationService({}, { noImplicitAdditionalProperties: 'ignore', bodyCoercion: false });
  const schema: TsoaRoute.PropertySchema = {
    dataType: 'array',
    array: { dataType: 'union', subSchemas: [{ dataType: 'double' }, { dataType: 'string' }] },
  };
  const valid: FieldErrors = {};
  const invalid: FieldErrors = {};

  expect(service.ValidateParam(schema, ['a', 1], 'body', valid, true)).to.deep.equal(['a', 1]);
  expect(valid).to.deep.equal({});
  expect(service.ValidateParam(schema, ['a', true, 1, false], 'body', invalid, true)).to.equal(undefined);
  expect(invalid).to.have.all.keys('body.$1', 'body.$3');
});

describe('Recursive unions and intersections', () => {
  const text: TsoaRoute.PropertySchema = { dataType: 'string', required: true };
  const node: TsoaRoute.PropertySchema = { dataType: 'union', subSchemas: [{ ref: 'Not' }, { ref: 'Group' }, { ref: 'Leaf' }] };
  const models: TsoaRoute.Models = {
    Leaf: { dataType: 'refObject', properties: { field: text }, additionalProperties: false },
    Not: { dataType: 'refObject', properties: { op: text, child: node }, additionalProperties: false },
    Group: { dataType: 'refObject', properties: { op: text, child: node, label: { dataType: 'string' } }, additionalProperties: false },
    Linked: { dataType: 'refAlias', type: { dataType: 'intersection', subSchemas: [{ ref: 'Link' }, { ref: 'Named' }] } },
    Link: { dataType: 'refObject', properties: { next: { ref: 'Linked' } }, additionalProperties: false },
    Named: { dataType: 'refObject', properties: { name: text }, additionalProperties: false },
    Filter: {
      dataType: 'refObject',
      properties: { op: text, child: { dataType: 'union', subSchemas: [{ ref: 'Filter' }, { dataType: 'array', array: { ref: 'Filter' } }] } },
      additionalProperties: false,
    },
    Tree: { dataType: 'refObject', properties: {}, additionalProperties: { dataType: 'union', subSchemas: [{ ref: 'Tree' }, { dataType: 'array', array: { ref: 'Tree' } }] } },
  };

  /** Validation looks up a model each time it follows a ref, so this fails once the work stops being proportional to the input. */
  const limitLookups = (most: number) => {
    let lookups = 0;
    return new Proxy(models, {
      get(target, name: string) {
        if (++lookups > most) {
          throw new Error(`more than ${most} model lookups`);
        }
        return target[name];
      },
    });
  };
  const nest = (depth: number, leaf: object, wrap: (child: object) => object) => Array.from({ length: depth }).reduce<object>(wrap, leaf);

  for (const noImplicitAdditionalProperties of ['silently-remove-extras', 'throw-on-extras', 'ignore'] as const) {
    it(`does not repeat the work of nested branches with ${noImplicitAdditionalProperties}`, () => {
      const validate = (ref: string, value: object, bodyCoercion: boolean) => {
        const errors: FieldErrors = {};
        const service = new ValidationService(limitLookups(20_000), { noImplicitAdditionalProperties, bodyCoercion });
        return { result: service.ValidateParam({ ref, required: true }, value, 'body', errors, true) as unknown, errors };
      };

      const invalid = validate(
        'Not',
        nest(50, { field: 1 }, child => ({ op: 'not', child })),
        false,
      );
      expect(invalid.errors).to.have.keys('body.child');

      const linked = nest(50, { name: 'last' }, next => ({ name: 'link', next }));
      expect(validate('Linked', structuredClone(linked), false)).to.deep.equal({ result: linked, errors: {} });

      const coerced = validate(
        'Filter',
        nest(30, { op: 1 }, child => ({ op: 'not', child })),
        true,
      );
      expect(coerced.errors).to.have.keys('body.child');

      const quoted = validate(
        'Tree',
        nest(30, { 'a"': 1 }, child => ({ 'a"': child })),
        true,
      );
      expect(quoted.errors).to.have.keys('body.a"');
    });
  }

  it('reports the failure of every member under its own path', () => {
    const service = new ValidationService(models, { noImplicitAdditionalProperties: 'throw-on-extras', bodyCoercion: true });
    const errors: FieldErrors = {};

    service.ValidateParam({ ref: 'Filter', required: true }, { op: 'not', child: { op: 1 } }, 'body', errors, true);

    expect(errors).to.deep.equal({
      'body.child': {
        message:
          'Could not match the union against any of the items. Issues: ' +
          '[{"body.child.op":{"message":"invalid string value","value":1}},{"body.child.$0.op":{"message":"invalid string value","value":1}}]',
        value: { op: 1 },
      },
    });
  });

  it('gives every request its own copy of an object default', () => {
    const service = new ValidationService(
      {
        Options: { dataType: 'refObject', properties: { tags: { dataType: 'array', array: { dataType: 'string' } } } },
        Body: { dataType: 'refObject', properties: { options: { ref: 'Options', default: { tags: ['a'] } } } },
      },
      { noImplicitAdditionalProperties: 'ignore', bodyCoercion: false },
    );
    const validate = () => service.ValidateParam({ ref: 'Body', required: true }, {}, 'body', {}, true) as { options: { tags: string[]; changed?: boolean } };

    const first = validate();
    first.options.tags.push('b');
    first.options.changed = true;

    expect(validate()).to.deep.equal({ options: { tags: ['a'] } });
  });

  it('returns objects that neither the input, the schema nor another position holds', () => {
    const settings = { theme: { dark: true } };
    const service = new ValidationService(
      {
        ...models,
        Page: {
          dataType: 'refObject',
          properties: { settings: { dataType: 'any', default: settings }, data: { dataType: 'any' }, child: { dataType: 'union', subSchemas: [{ ref: 'Page' }, { ref: 'Leaf' }] } },
        },
      },
      { noImplicitAdditionalProperties: 'ignore', bodyCoercion: false },
    );
    const input = { data: { rows: [1] }, child: { data: { rows: [2] } } };
    const schema: TsoaRoute.PropertySchema = { dataType: 'union', subSchemas: [{ ref: 'Page' }, { ref: 'Leaf' }] };

    const page = service.ValidateParam(schema, input, 'body', {}, true) as { settings: typeof settings; data: { rows: number[] }; child: { settings: typeof settings; data: { rows: number[] } } };
    page.settings.theme.dark = false;
    page.child.data.rows.push(3);

    expect(settings).to.deep.equal({ theme: { dark: true } });
    expect(page.child.settings).to.deep.equal({ theme: { dark: true } });
    expect(input).to.deep.equal({ data: { rows: [1] }, child: { data: { rows: [2] } } });
  });

  it('validates a value on its own after an earlier one ran out of stack', () => {
    const service = new ValidationService(
      { ...models, Note: { dataType: 'refObject', properties: { data: { dataType: 'any' }, child: { dataType: 'union', subSchemas: [{ ref: 'Note' }, { ref: 'Leaf' }] } } } },
      { noImplicitAdditionalProperties: 'ignore', bodyCoercion: false },
    );
    const validate = (value: object) => service.ValidateParam({ dataType: 'union', subSchemas: [{ ref: 'Note' }, { ref: 'Leaf' }] }, value, 'body', {}, true) as unknown;
    const note = { data: { rows: [1] } };

    // The smaller depths run out while validating, the larger ones already while copying the value.
    for (const depth of [2_000, 3_000, 4_000, 20_000]) {
      expect(() => validate(nest(depth, note, child => ({ child })))).to.throw(RangeError);

      const validated = validate(note) as typeof note;
      expect(validated).to.deep.equal(note);
      expect(validated.data).not.to.equal(note.data);
    }
  });

  it('starts every value with an empty recursion guard', () => {
    const json: TsoaRoute.Models = { Json: { dataType: 'refAlias', type: { dataType: 'union', subSchemas: [{ dataType: 'string' }, { dataType: 'array', array: { ref: 'Json' } }] } } };
    const service = new ValidationService(json, { noImplicitAdditionalProperties: 'ignore', bodyCoercion: false });
    const errors: FieldErrors = {};
    const validate = () => service.ValidateParam({ ref: 'Json', required: true }, ['text'], 'body', errors, true) as unknown;

    const guard = service['refRecursionGuard'] as { leave: (value: unknown, ref: string) => void };
    const leave = guard.leave.bind(guard);
    guard.leave = (value, ref) => {
      if (value === 'text') {
        throw new Error('interrupted');
      }
      leave(value, ref);
    };
    expect(validate).to.throw('interrupted');
    Reflect.deleteProperty(guard, 'leave');

    expect(validate()).to.deep.equal(['text']);
    expect(errors).to.deep.equal({});
  });
});

describe('Work and results of unions, intersections and numbers', () => {
  const config = { noImplicitAdditionalProperties: 'silently-remove-extras', bodyCoercion: false } as const;
  const literals: TsoaRoute.PropertySchema = { dataType: 'union', subSchemas: Array.from({ length: 50 }, (_, index) => ({ dataType: 'enum', enums: [`v${index}`] })) };

  class CountingService extends ValidationService {
    public validated = 0;

    public override ValidateParam(...args: Parameters<ValidationService['ValidateParam']>) {
      this.validated++;
      return super.ValidateParam(...args) as unknown;
    }
  }

  it('compares literal members without validating them', () => {
    const service = new CountingService({}, config);

    expect(service.ValidateParam(literals, 'v49', 'body', {}, true)).to.equal('v49');
    expect(service.validated).to.equal(1);
  });

  it('only makes the errors of literal members that the summary shows', () => {
    const service = new CountingService({}, config);
    const errors: FieldErrors = {};

    service.ValidateParam(literals, 'x', 'body', errors, true);

    expect(service.validated).to.equal(4);
    expect(errors.body.message).to.equal(
      'Could not match the union against any of the items. Issues: [' +
        `{"body":{"message":"should be one of the following; ['v0']","value":"x"}},` +
        `{"body":{"message":"should be one of the following; ['v1']","value":"x"}},` +
        `{"body":{"message":"should be one of the following; ['v2']","value":"x"}},` +
        '...and 47 more errors]',
    );
  });

  it('gives a coerced value to the first literal with its text', () => {
    const service = new ValidationService({}, { ...config, bodyCoercion: true });
    const union = (...enums: Array<string | number>): TsoaRoute.PropertySchema => ({ dataType: 'union', subSchemas: enums.map(value => ({ dataType: 'enum', enums: [value] })) });

    expect(service.ValidateParam(union(1, '1'), '1', 'body', {}, true)).to.equal(1);
    expect(service.ValidateParam(union('1', 1), 1, 'body', {}, true)).to.equal('1');
  });

  it('reads a number like its text', () => {
    const service = new ValidationService({}, config);
    const validate = (dataType: 'integer' | 'double', value: unknown) => service.ValidateParam({ dataType }, value, 'body', {}, true) as unknown;

    for (const dataType of ['integer', 'double'] as const) {
      expect(Object.is(validate(dataType, -0), 0)).to.equal(true);
      expect(validate(dataType, Infinity)).to.equal(undefined);
      expect(validate(dataType, NaN)).to.equal(undefined);
    }
    expect(validate('integer', 1e20)).to.equal(1e20);
    expect(validate('integer', 1e21)).to.equal(undefined);
    expect(validate('integer', 1.5)).to.equal(undefined);
    expect(validate('double', 1e21)).to.equal(1e21);
  });
});

describe('Intersections of unions and long lists of literals', () => {
  const text: TsoaRoute.PropertySchema = { dataType: 'string', required: true };
  const objectWith = (...names: string[]): TsoaRoute.PropertySchema => ({ dataType: 'nestedObjectLiteral', nestedProperties: Object.fromEntries(names.map(name => [name, text])) });
  const unionOf = (...subSchemas: TsoaRoute.PropertySchema[]): TsoaRoute.PropertySchema => ({ dataType: 'union', subSchemas });
  const literal = (value: string | number | null): TsoaRoute.PropertySchema => ({ dataType: 'enum', enums: [value] });

  const validate = (schema: TsoaRoute.PropertySchema, value: unknown, noImplicitAdditionalProperties: 'throw-on-extras' | 'silently-remove-extras' | 'ignore', bodyCoercion = false) => {
    const errors: FieldErrors = {};
    const result = new ValidationService({}, { noImplicitAdditionalProperties, bodyCoercion }).ValidateParam(schema, value, 'body', errors, true) as unknown;
    return { result, errors };
  };

  const countModels = (run: () => void) => {
    const { prototype } = ValidationService;
    const original = Object.getOwnPropertyDescriptor(prototype, 'validateModel')!;
    let count = 0;
    Object.defineProperty(prototype, 'validateModel', {
      ...original,
      value(this: ValidationService, input: Parameters<ValidationService['validateModel']>[0]) {
        count++;
        return (original.value as ValidationService['validateModel']).call(this, input) as unknown;
      },
    });
    try {
      run();
      return count;
    } finally {
      Object.defineProperty(prototype, 'validateModel', original);
    }
  };

  for (const mode of ['throw-on-extras', 'silently-remove-extras', 'ignore'] as const) {
    it(`does not validate every combination with ${mode}`, () => {
      const indexes = Array.from({ length: 6 }, (_, index) => index);
      const value = Object.fromEntries(indexes.map(index => [`b${index}`, 'x']));
      const separate = indexes.map(index => unionOf(objectWith(`a${index}`), objectWith(`b${index}`), objectWith(`c${index}`)));
      // The parts share a name, and the first combination matches.
      const shared = indexes.map(index => unionOf(objectWith('b0', `b${index}`), objectWith(`a${index}`), objectWith(`c${index}`)));

      for (const subSchemas of [separate, shared]) {
        const models = countModels(() => expect(validate({ dataType: 'intersection', subSchemas }, value, mode)).to.deep.equal({ result: value, errors: {} }));
        expect(models).to.be.at.most(3 * subSchemas.length);
      }
    });
  }

  it('only allows the properties of members that match together', () => {
    const schema: TsoaRoute.PropertySchema = { dataType: 'intersection', subSchemas: [unionOf(objectWith('a'), objectWith('a', 'b')), objectWith('c')] };
    const open: TsoaRoute.PropertySchema = { dataType: 'intersection', subSchemas: [objectWith('a'), { ...objectWith('c'), additionalProperties: true }] };

    expect(validate(schema, { a: '1', b: '2', c: '3' }, 'throw-on-extras')).to.deep.equal({ result: { a: '1', b: '2', c: '3' }, errors: {} });
    for (const value of [
      { a: '1', b: 2, c: '3' },
      { a: '1', c: '3', d: '4' },
    ]) {
      expect(validate(schema, value, 'throw-on-extras').errors.body.message).to.equal('Could not match intersection against any of the possible combinations: [["a","c"],["a","b","c"]]');
    }
    expect(validate(open, { a: '1', c: '3', d: '4' }, 'throw-on-extras').errors).to.deep.equal({});
  });

  it('finds a member of a long union without walking its literals', () => {
    let reads = 0;
    const literals = new Proxy([...Array.from({ length: 100 }, (_, index) => literal(`v${index}`)), literal(null)], {
      get(target, key, receiver) {
        reads++;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    const union: TsoaRoute.PropertySchema = { dataType: 'union', subSchemas: literals };
    const service = new ValidationService({}, { noImplicitAdditionalProperties: 'ignore', bodyCoercion: false });
    const find = (value: unknown) => service.ValidateParam({ dataType: 'array', array: union }, [value], 'body', {}, true) as unknown;
    find('v0');

    for (const value of ['v99', null]) {
      reads = 0;
      expect(find(value)).to.deep.equal([value]);
      expect(reads).to.be.lessThan(10);
    }
  });

  it('coerces to the first literal with the text, and prefers an equal one next to it', () => {
    const fill = Array.from({ length: 10 }, (_, index) => literal(`v${index}`));

    expect(validate(unionOf(...fill, literal(1), literal('1')), '1', 'ignore', true).result).to.equal(1);
    expect(validate(unionOf(...fill, literal(1), literal('1')), '1', 'ignore').result).to.equal('1');
    expect(validate(unionOf(...fill, { dataType: 'enum', enums: [1, '1'] }), '1', 'ignore', true).result).to.equal('1');
    expect(validate(unionOf(...fill, literal(null)), 'null', 'ignore', true).result).to.equal(null);
  });
});
