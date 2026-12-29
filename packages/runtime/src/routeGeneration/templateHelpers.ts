import isInt from 'validator/lib/isInt.js';
import isISO8601 from 'validator/lib/isISO8601.js';
import { assertNever } from '../utils/assertNever';
import { patternRegExp } from '../utils/patternRegExp';
import { AdditionalProps } from './additionalProps';
import { BranchMemo, maskPath } from './branchMemo';
import { shortenPath } from './errorPath';
import { Literal, MAX_WALKED_LITERALS, literalIndexOf } from './literalIndex';
import { RefRecursionGuard } from './refRecursionGuard';
import { TsoaRoute, isDefaultForAdditionalPropertiesAllowed } from './tsoa-route';
import { Tsoa } from '../metadataGeneration/tsoa';
import ValidatorKey = Tsoa.ValidatorKey;

/**
 * validator's isFloat builds this expression on every call, and its toFloat then calls
 * isFloat again, which made two regular expression compilations the dominant cost of
 * validating a numeric parameter. The expression and the values it has to reject anyway are
 * lifted verbatim from validator so the accepted set is unchanged.
 */
const floatPattern = /^(?:[-+])?(?:[0-9]+)?(?:\.[0-9]*)?(?:[eE][+-]?(?:[0-9]+))?$/;
const notFloats = new Set(['', '.', ',', '-', '+']);

/**
 * The finite number a string denotes, or undefined when it denotes no usable number. The
 * expression accepts a few strings that hold no digits at all - 'e3', '.e1' - which
 * parseFloat turns into NaN, so the result has to be checked rather than trusted.
 */
function toFiniteNumber(value: string, parse: (value: string) => number): number | undefined {
  const parsed = parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function toFloatValue(value: unknown): number | undefined {
  if (typeof value === 'number') {
    // Adding 0 turns -0 into 0, as its text does.
    return Number.isFinite(value) ? value + 0 : undefined;
  }
  const text = String(value);
  return notFloats.has(text) || !floatPattern.test(text) ? undefined : toFiniteNumber(text, parseFloat);
}

function toIntValue(value: unknown): number | undefined {
  if (typeof value === 'number') {
    // From 1e21 on, the text of a number has an exponent, which isn't an integer.
    return Number.isInteger(value) && Math.abs(value) < 1e21 ? value + 0 : undefined;
  }
  const text = String(value);
  return isInt(text) ? toFiniteNumber(text, digits => parseInt(digits, 10)) : undefined;
}

/**
 * A model's property names, cached against the schema's `properties` object. The generated
 * routes declare that object once, so the name set behind it never changes, while validation
 * needs it for every object it walks.
 */
const propertyNames = new WeakMap<object, Set<string>>();

function propertyNamesOf(properties: { [name: string]: unknown }): Set<string> {
  let names = propertyNames.get(properties);

  if (!names) {
    names = new Set(Object.keys(properties));
    propertyNames.set(properties, names);
  }

  return names;
}

/**
 * A model's properties as an entry list, cached the same way, so walking them does not
 * rebuild the list per object.
 */
const propertyEntries = new WeakMap<object, Array<[string, TsoaRoute.PropertySchema]>>();

function propertyEntriesOf(properties: { [name: string]: TsoaRoute.PropertySchema }): Array<[string, TsoaRoute.PropertySchema]> {
  let entries = propertyEntries.get(properties);

  if (!entries) {
    entries = Object.entries(properties);
    propertyEntries.set(properties, entries);
  }

  return entries;
}

/** Whether any field failed, without building the array of keys to count it. */
function hasFieldErrors(fieldErrors: FieldErrors): boolean {
  for (const key in fieldErrors) {
    if (Object.prototype.hasOwnProperty.call(fieldErrors, key)) {
      return true;
    }
  }

  return false;
}

/**
 * How many fields have failed. A value is invalid when this rises while it is validated. A branch that
 * collects its own errors sets this back, because its failures aren't the surrounding value's.
 */
let failures = 0;

/** A second error for the same field replaces the first and is no new failure. */
function addFieldError(fieldErrors: FieldErrors, field: string, error: FieldErrors[string]) {
  if (!Object.hasOwn(fieldErrors, field)) {
    failures++;
  }
  fieldErrors[field] = error;
}

/**
 * Whether a model can reach itself, cached per model set. Only a model that can is able to
 * recurse, so only that one needs the guard ValidateParam keeps against circular values -
 * and the guard costs a string and two set operations at every reference it walks.
 */
const isRecursiveRef = rememberPerRef((models, ref) => canReachRef(models, ref, ref, new Set()));

/** Whether validating a ref can branch into unions or intersections of objects, cached the same way. */
const isBranchingRef = rememberPerRef((models, ref) => canBranch(models, { ref }, new Set()));

function rememberPerRef(compute: (models: TsoaRoute.Models, ref: string) => boolean) {
  const known = new WeakMap<TsoaRoute.Models, Map<string, boolean>>();

  return (models: TsoaRoute.Models, ref: string): boolean => {
    let refs = known.get(models);
    if (!refs) {
      refs = new Map();
      known.set(models, refs);
    }
    let result = refs.get(ref);
    if (result === undefined) {
      result = compute(models, ref);
      refs.set(ref, result);
    }
    return result;
  };
}

function canReachRef(models: TsoaRoute.Models, from: string, target: string, visited: Set<string>): boolean {
  if (visited.has(from)) {
    return false;
  }
  visited.add(from);

  const model = models[from];
  if (!model) {
    return false;
  }

  if (model.dataType === 'refEnum') {
    return false;
  }

  const schemas = model.dataType === 'refAlias' ? [model.type] : Object.values(model.properties);
  return schemas.some(schema => schemaReachesRef(models, schema, target, visited));
}

function schemaReachesRef(models: TsoaRoute.Models, schema: TsoaRoute.PropertySchema | boolean | undefined, target: string, visited: Set<string>): boolean {
  if (!schema || typeof schema === 'boolean') {
    return false;
  }

  if (schema.ref) {
    return schema.ref === target || canReachRef(models, schema.ref, target, visited);
  }

  return childSchemasOf(schema).some(child => schemaReachesRef(models, child, target, visited));
}

function childSchemasOf(schema: TsoaRoute.PropertySchema): Array<TsoaRoute.PropertySchema | boolean | undefined> {
  return [
    schema.array,
    schema.additionalProperties,
    ...(schema.subSchemas || []),
    ...Object.values(schema.nestedProperties || {}),
    ...(schema.tuple ? [...schema.tuple.items, schema.tuple.rest] : []),
  ];
}

function canBranch(models: TsoaRoute.Models, schema: TsoaRoute.PropertySchema | boolean | undefined, visited: Set<string>): boolean {
  if (!schema || typeof schema === 'boolean') {
    return false;
  }
  if (schema.dataType === 'intersection') {
    return true;
  }
  if (schema.dataType === 'union') {
    return !!schema.subSchemas?.some(member => (member.ref ? models[member.ref]?.dataType !== 'refEnum' : member.subSchemas || childSchemasOf(member).some(Boolean)));
  }
  if (!schema.ref) {
    return childSchemasOf(schema).some(child => canBranch(models, child, visited));
  }

  const model = models[schema.ref];
  if (visited.has(schema.ref) || !model || model.dataType === 'refEnum') {
    return false;
  }
  visited.add(schema.ref);
  const schemas = model.dataType === 'refAlias' ? [model.type] : [...Object.values(model.properties), model.additionalProperties];
  return schemas.some(child => canBranch(models, child, visited));
}

/** Strict ISO 8601 also covers forms such as `2021-W22-3` that Date reads as an invalid date. */
const isParseableISO8601 = (value: string) => isISO8601(value, { strict: true }) && !Number.isNaN(Date.parse(value));

const PROTOTYPE_KEY = '__proto__';

function isBufferJson(value: unknown): value is { type: 'Buffer'; data: unknown } {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'Buffer' && 'data' in value;
}

function isByteArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255);
}

// Same identity semantics as an indexOf scan: NaN never matches, objects compare by reference.
function hasDuplicateItems(items: unknown[]): boolean {
  const seen = new Set<unknown>();
  for (const item of items) {
    if (Number.isNaN(item)) {
      continue;
    }
    if (seen.has(item)) {
      return true;
    }
    seen.add(item);
  }
  return false;
}

/** Whether a schema only accepts literals or undefined, so that no object matches it. */
function isLiteralSchema(schema: TsoaRoute.PropertySchema): boolean {
  return schema.dataType === 'enum' || schema.dataType === 'undefined';
}

const MAX_SUMMARIZED_ERRORS = 3;

interface UnionDiscriminator {
  name: string;
  members: Map<string | number | boolean | null, TsoaRoute.PropertySchema>;
}

interface UnionTraits {
  discriminator: UnionDiscriminator | undefined;
  /** Whether a member can branch again, which is when branches repeat each other's work. */
  nestsBranches: boolean;
  /** How many members come before the first that isn't a literal. */
  leadingLiterals: number;
  /** The index of the last member that can match an object. */
  lastObjectMember: number;
}

export class ValidationService {
  constructor(
    private readonly models: TsoaRoute.Models,
    private readonly config: AdditionalProps,
    private readonly refRecursionGuard = new RefRecursionGuard(),
    private readonly branchMemo = new BranchMemo(),
    private readonly unionTraits = new WeakMap<TsoaRoute.PropertySchema, UnionTraits>(),
    private readonly independentParts = new WeakMap<TsoaRoute.PropertySchema[], TsoaRoute.RefObjectModelSchema[][] | null>(),
  ) {}

  public ValidateParam(property: TsoaRoute.PropertySchema, rawValue: any, name = '', fieldErrors: FieldErrors, isBodyParam: boolean, parent = '') {
    let value = rawValue;
    // If undefined is allowed type, we can move to value validation
    if (value === undefined && property.dataType !== 'undefined') {
      // If there's either default value or datatype is union with undefined valid, we can just set it and move to validation
      if (property.default !== undefined || (property.dataType === 'union' && property.subSchemas?.some(p => p.dataType === 'undefined'))) {
        // An object default belongs to the schema, and later requests get it too.
        value = this.deepClone(property.default);
      } else if (property.required) {
        // If value can be typed as undefined, there's no need to check mandatoriness here.
        let message = `'${name}' is required`;
        if (property.validators) {
          const validators = property.validators;
          Object.keys(validators).forEach((key: string) => {
            const errorMsg = validators[key as ValidatorKey]?.errorMsg;
            if (key.startsWith('is') && errorMsg) {
              message = errorMsg;
            }
          });
        }
        addFieldError(fieldErrors, parent + name, {
          message,
          value,
        });
        return;
      } else {
        return value;
      }
    }

    switch (property.dataType) {
      case 'string':
        return this.validateString(name, value, fieldErrors, property.validators as StringValidator, parent);
      case 'boolean':
        return this.validateBool(name, value, fieldErrors, isBodyParam, property.validators, parent);
      case 'integer':
      case 'long':
        return this.validateInt(name, value, fieldErrors, isBodyParam, property.validators as IntegerValidator, parent);
      case 'float':
      case 'double':
        return this.validateFloat(name, value, fieldErrors, isBodyParam, property.validators as FloatValidator, parent);
      case 'enum':
        return this.validateEnum(name, value, fieldErrors, property.enums, parent, isBodyParam);
      case 'array':
        return this.validateArray(name, value, fieldErrors, isBodyParam, property.array, property.validators as ArrayValidator, parent);
      case 'tuple':
        return this.validateTuple(name, value, fieldErrors, isBodyParam, property.tuple, parent);
      case 'date':
        return this.validateDate(name, value, fieldErrors, isBodyParam, property.validators as DateValidator, parent);
      case 'datetime':
        return this.validateDateTime(name, value, fieldErrors, isBodyParam, property.validators as DateTimeValidator, parent);
      case 'buffer':
        return this.validateBuffer(name, value, fieldErrors, parent);
      case 'union':
        return this.validateUnion(name, value, fieldErrors, isBodyParam, property, parent);
      case 'intersection':
        return this.validateIntersection(name, value, fieldErrors, isBodyParam, property.subSchemas, parent);
      case 'undefined':
        return this.validateUndefined(name, value, fieldErrors, parent);
      case 'never':
        addFieldError(fieldErrors, parent + name, { message: 'value is not allowed', value });
        return;
      case 'any':
        return value;
      case 'nestedObjectLiteral':
        return this.validateNestedObjectLiteral(name, value, fieldErrors, isBodyParam, property.nestedProperties, property.additionalProperties, parent);
      default:
        if (property.ref) {
          if (this.branchMemo.active && typeof value === 'object' && value !== null && isBranchingRef(this.models, property.ref)) {
            this.branchMemo.visits++;
            // The recursion guard rejects some refs under a ref in progress that it would accept elsewhere.
            if (this.branchMemo.recording && !this.refRecursionGuard.isActive(value)) {
              return this.validateRefOnce(property.ref, name, value, fieldErrors, isBodyParam, parent);
            }
          }

          const modelDefinition = this.models[property.ref];

          // Only a model that can reach itself is able to recurse, so the guard below is
          // skipped for the models that cannot.
          if (!isRecursiveRef(this.models, property.ref)) {
            return this.validateModel({ name, value, modelDefinition, fieldErrors, isBodyParam, parent });
          }

          if (!this.refRecursionGuard.enter(value, property.ref)) {
            addFieldError(fieldErrors, parent + name, { message: `circular reference to '${property.ref}' cannot be validated` });
            return;
          }

          try {
            return this.validateModel({ name, value, modelDefinition, fieldErrors, isBodyParam, parent });
          } finally {
            this.refRecursionGuard.leave(value, property.ref);
          }
        }
        return value;
    }
  }

  /** Forgets the values of an earlier validation. */
  public reset(): void {
    this.refRecursionGuard.clear();
  }

  /** Validates a node of the snapshot against a ref, or repeats what that gave the first time. */
  private validateRefOnce(ref: string, name: string, value: object, fieldErrors: FieldErrors, isBodyParam: boolean, parent: string): unknown {
    const path = parent + name;
    const outcomes = this.branchMemo.outcomesOf(ref, this.config.noImplicitAdditionalProperties);
    let outcome = outcomes.get(value);

    // Coercion validates an object again as the only item of an array, under another path.
    const at = !outcome || outcome.failures === 0 || outcome.errors.has(path) ? path : maskPath(path);
    let errors = outcome?.errors.get(at);
    if (!outcome || (!errors && outcome.failures > 0)) {
      errors = {};
      const start = failures;
      const { visits } = this.branchMemo;
      const validated = this.validateUnguardedRef(ref, at, value, errors, isBodyParam);
      outcome ??= { value: validated, failures: failures - start, errors: new Map() };
      failures = start;
      if (outcome.failures > 0) {
        outcome.errors.set(at, errors);
      }
      // Without a nested visit there is little work to save, and a large body has many such values.
      if (this.branchMemo.visits > visits) {
        outcomes.set(value, outcome);
      }
    }
    if (!errors || outcome.failures === 0) {
      return outcome.value;
    }
    if (at !== path) {
      errors = this.branchMemo.moveErrors(errors, at, path);
    }
    // A field that has failed already doesn't count as a new failure, which can change the outcome.
    if (Object.keys(errors).some(field => Object.hasOwn(fieldErrors, field))) {
      return this.validateUnguardedRef(ref, path, value, fieldErrors, isBodyParam);
    }
    Object.assign(fieldErrors, errors);
    failures += outcome.failures;
    return outcome.value;
  }

  /** Validates a value that no ref in progress holds, so the recursion guard always lets it in. */
  private validateUnguardedRef(ref: string, path: string, value: object, fieldErrors: FieldErrors, isBodyParam: boolean): unknown {
    const isRecursive = isRecursiveRef(this.models, ref);
    if (isRecursive) {
      this.refRecursionGuard.enter(value, ref);
    }
    try {
      return this.validateModel({ name: path, value, modelDefinition: this.models[ref], fieldErrors, isBodyParam });
    } finally {
      if (isRecursive) {
        this.refRecursionGuard.leave(value, ref);
      }
    }
  }

  public hasCorrectJsType(value: any, type: 'object' | 'boolean' | 'number' | 'string', isBodyParam: boolean) {
    return !isBodyParam || this.config.bodyCoercion || typeof value === type;
  }

  public validateNestedObjectLiteral(
    name: string,
    value: any,
    fieldErrors: FieldErrors,
    isBodyParam: boolean,
    nestedProperties: { [name: string]: TsoaRoute.PropertySchema } | undefined,
    additionalProperties: TsoaRoute.PropertySchema | boolean | undefined,
    parent: string,
  ) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      addFieldError(fieldErrors, parent + name, {
        message: `invalid object`,
        value,
      });
      return;
    }

    value = this.writable(value);
    const start = failures;

    if (!nestedProperties) {
      throw new Error(
        'internal tsoa error: ' +
          'the metadata that was generated should have had nested property schemas since it’s for a nested object,' +
          'however it did not. ' +
          'Please file an issue with tsoa at https://github.com/iffa/tsoa/issues',
      );
    }

    const propHandling = this.config.noImplicitAdditionalProperties;
    if (propHandling !== 'ignore') {
      const excessProps = this.getExcessPropertiesFor({ dataType: 'refObject', properties: nestedProperties, additionalProperties }, Object.keys(value));
      if (excessProps.length > 0) {
        if (propHandling === 'silently-remove-extras') {
          excessProps.forEach(excessProp => {
            delete value[excessProp];
          });
        }
        if (propHandling === 'throw-on-extras') {
          addFieldError(fieldErrors, parent + name, {
            message: `"${excessProps.join(',')}" is an excess property and therefore is not allowed`,
            value: Object.fromEntries(excessProps.toReversed().map(propName => [propName, value[propName]])),
          });
        }
      }
    }

    const childPath = this.branchMemo.shorten(parent + name) + '.';

    for (const [key, nestedProperty] of propertyEntriesOf(nestedProperties)) {
      const validatedProp = this.ValidateParam(nestedProperty, value[key], key, fieldErrors, isBodyParam, childPath);

      // Add value from validator if it's not undefined or if value is required and unfedined is valid type
      if (validatedProp !== undefined || (nestedProperty.dataType === 'undefined' && nestedProperty.required)) {
        value[key] = validatedProp;
      }
    }

    if (typeof additionalProperties === 'object' && typeof value === 'object') {
      // An own "__proto__" key was already rejected above, unless extras are ignored. Then it is validated like any other key.
      const keys = Object.keys(value).filter(key => !Object.hasOwn(nestedProperties, key) && (key !== PROTOTYPE_KEY || propHandling === 'ignore'));
      keys.forEach(key => {
        const validatedProp = this.ValidateParam(additionalProperties, value[key], shortenPath(key), fieldErrors, isBodyParam, childPath);
        // Add value from validator if it's not undefined or if value is required and unfedined is valid type
        if (validatedProp !== undefined || (additionalProperties.dataType === 'undefined' && additionalProperties.required)) {
          value[key] = validatedProp;
        }
      });
    }

    if (failures > start) {
      return;
    }

    return value;
  }

  /**
   * The first numeric bound the value breaks, or undefined when it is within all of them.
   * `minimum`/`maximum` are inclusive; `exclusiveMinimum`/`exclusiveMaximum` are not.
   */
  private checkNumberBounds(numberValue: number, validators: IntegerValidator | FloatValidator): string | undefined {
    const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = validators;
    if (minimum?.value !== undefined && minimum.value > numberValue) {
      return minimum.errorMsg || `min ${minimum.value}`;
    }
    if (maximum?.value !== undefined && maximum.value < numberValue) {
      return maximum.errorMsg || `max ${maximum.value}`;
    }
    if (exclusiveMinimum?.value !== undefined && exclusiveMinimum.value >= numberValue) {
      return exclusiveMinimum.errorMsg || `exclusiveMin ${exclusiveMinimum.value}`;
    }
    if (exclusiveMaximum?.value !== undefined && exclusiveMaximum.value <= numberValue) {
      return exclusiveMaximum.errorMsg || `exclusiveMax ${exclusiveMaximum.value}`;
    }
    return undefined;
  }

  public validateInt(name: string, value: any, fieldErrors: FieldErrors, isBodyParam: boolean, validators?: IntegerValidator, parent = '') {
    const intValue = toIntValue(value);
    if (!this.hasCorrectJsType(value, 'number', isBodyParam) || intValue === undefined) {
      let message = `invalid integer number`;
      if (validators) {
        if (validators.isInt && validators.isInt.errorMsg) {
          message = validators.isInt.errorMsg;
        }
        if (validators.isLong && validators.isLong.errorMsg) {
          message = validators.isLong.errorMsg;
        }
      }
      addFieldError(fieldErrors, parent + name, {
        message,
        value,
      });
      return;
    }

    const numberValue = intValue;
    if (!validators) {
      return numberValue;
    }

    const brokenBound = this.checkNumberBounds(numberValue, validators);
    if (brokenBound !== undefined) {
      addFieldError(fieldErrors, parent + name, {
        message: brokenBound,
        value,
      });
      return;
    }

    return numberValue;
  }

  public validateFloat(name: string, value: any, fieldErrors: FieldErrors, isBodyParam: boolean, validators?: FloatValidator, parent = '') {
    const floatValue = toFloatValue(value);
    if (!this.hasCorrectJsType(value, 'number', isBodyParam) || floatValue === undefined) {
      let message = 'invalid float number';
      if (validators) {
        if (validators.isFloat && validators.isFloat.errorMsg) {
          message = validators.isFloat.errorMsg;
        }
        if (validators.isDouble && validators.isDouble.errorMsg) {
          message = validators.isDouble.errorMsg;
        }
      }
      addFieldError(fieldErrors, parent + name, {
        message,
        value,
      });
      return;
    }

    const numberValue = floatValue;
    if (!validators) {
      return numberValue;
    }

    const brokenBound = this.checkNumberBounds(numberValue, validators);
    if (brokenBound !== undefined) {
      addFieldError(fieldErrors, parent + name, {
        message: brokenBound,
        value,
      });
      return;
    }

    return numberValue;
  }

  public validateEnum(
    name: string,
    value: unknown,
    fieldErrors: FieldErrors,
    members?: Array<string | number | boolean | null>,
    parent = '',
    isBodyParam = false,
  ): string | number | boolean | null | undefined {
    if (!members || members.length === 0) {
      addFieldError(fieldErrors, parent + name, {
        message: 'no member',
        value,
      });
      return;
    }

    const match = this.findEnumMember(value, members, isBodyParam);
    if (match === undefined) {
      const membersInQuotes = members.map(member => (typeof member === 'string' ? `'${member}'` : String(member)));
      addFieldError(fieldErrors, parent + name, {
        message: `should be one of the following; [${membersInQuotes.join(',')}]`,
        value,
      });
      return;
    }

    return match;
  }

  /** The member that a value equals, or that its text equals where values are coerced. */
  private findEnumMember(value: unknown, members: Literal[] | undefined, isBodyParam: boolean): Literal | undefined {
    if (members && members.length > MAX_WALKED_LITERALS) {
      return literalIndexOf(members, () => [members]).find(value, this.comparesText(value, isBodyParam));
    }
    const match = members?.find(member => member === value);
    return match !== undefined || !this.comparesText(value, isBodyParam) ? match : members?.find(member => String(member) === String(value));
  }

  private comparesText(value: unknown, isBodyParam: boolean): boolean {
    return value !== null && value !== undefined && typeof value !== 'object' && (!isBodyParam || !!this.config.bodyCoercion);
  }

  public validateDate(name: string, value: any, fieldErrors: FieldErrors, isBodyParam: boolean, validators?: DateValidator, parent = '') {
    if (!this.hasCorrectJsType(value, 'string', isBodyParam) || !isParseableISO8601(String(value))) {
      const message = validators && validators.isDate && validators.isDate.errorMsg ? validators.isDate.errorMsg : `invalid ISO 8601 date format, i.e. YYYY-MM-DD`;
      addFieldError(fieldErrors, parent + name, {
        message,
        value,
      });
      return;
    }

    const dateValue = new Date(String(value));
    if (!validators) {
      return dateValue;
    }
    if (validators.minDate && validators.minDate.value) {
      const minDate = new Date(validators.minDate.value);
      if (minDate.getTime() > dateValue.getTime()) {
        addFieldError(fieldErrors, parent + name, {
          message: validators.minDate.errorMsg || `minDate '${validators.minDate.value}'`,
          value,
        });
        return;
      }
    }
    if (validators.maxDate && validators.maxDate.value) {
      const maxDate = new Date(validators.maxDate.value);
      if (maxDate.getTime() < dateValue.getTime()) {
        addFieldError(fieldErrors, parent + name, {
          message: validators.maxDate.errorMsg || `maxDate '${validators.maxDate.value}'`,
          value,
        });
        return;
      }
    }
    return dateValue;
  }

  public validateDateTime(name: string, value: any, fieldErrors: FieldErrors, isBodyParam: boolean, validators?: DateTimeValidator, parent = '') {
    if (!this.hasCorrectJsType(value, 'string', isBodyParam) || !isParseableISO8601(String(value))) {
      const message = validators && validators.isDateTime && validators.isDateTime.errorMsg ? validators.isDateTime.errorMsg : `invalid ISO 8601 datetime format, i.e. YYYY-MM-DDTHH:mm:ss`;
      addFieldError(fieldErrors, parent + name, {
        message,
        value,
      });
      return;
    }

    const datetimeValue = new Date(String(value));
    if (!validators) {
      return datetimeValue;
    }
    if (validators.minDate && validators.minDate.value) {
      const minDate = new Date(validators.minDate.value);
      if (minDate.getTime() > datetimeValue.getTime()) {
        addFieldError(fieldErrors, parent + name, {
          message: validators.minDate.errorMsg || `minDate '${validators.minDate.value}'`,
          value,
        });
        return;
      }
    }
    if (validators.maxDate && validators.maxDate.value) {
      const maxDate = new Date(validators.maxDate.value);
      if (maxDate.getTime() < datetimeValue.getTime()) {
        addFieldError(fieldErrors, parent + name, {
          message: validators.maxDate.errorMsg || `maxDate '${validators.maxDate.value}'`,
          value,
        });
        return;
      }
    }
    return datetimeValue;
  }

  public validateString(name: string, value: any, fieldErrors: FieldErrors, validators?: StringValidator, parent = '') {
    if (typeof value !== 'string') {
      const message = validators && validators.isString && validators.isString.errorMsg ? validators.isString.errorMsg : `invalid string value`;
      addFieldError(fieldErrors, parent + name, {
        message,
        value,
      });
      return;
    }

    const stringValue = String(value);
    if (!validators) {
      return stringValue;
    }
    if (validators.minLength && validators.minLength.value !== undefined) {
      if (validators.minLength.value > stringValue.length) {
        addFieldError(fieldErrors, parent + name, {
          message: validators.minLength.errorMsg || `minLength ${validators.minLength.value}`,
          value,
        });
        return;
      }
    }
    if (validators.maxLength && validators.maxLength.value !== undefined) {
      if (validators.maxLength.value < stringValue.length) {
        addFieldError(fieldErrors, parent + name, {
          message: validators.maxLength.errorMsg || `maxLength ${validators.maxLength.value}`,
          value,
        });
        return;
      }
    }
    if (validators.pattern && validators.pattern.value) {
      if (!patternRegExp(validators.pattern.value).test(String(stringValue))) {
        addFieldError(fieldErrors, parent + name, {
          message: validators.pattern.errorMsg || `Not match in '${validators.pattern.value}'`,
          value,
        });
        return;
      }
    }
    return stringValue;
  }

  public validateBool(name: string, value: any, fieldErrors: FieldErrors, isBodyParam: boolean, validators?: BooleanValidator, parent = '') {
    if (value === true || value === false) {
      return value;
    }

    if (!isBodyParam || this.config.bodyCoercion === true) {
      if (String(value).toLowerCase() === 'true') {
        return true;
      }
      if (String(value).toLowerCase() === 'false') {
        return false;
      }
    }

    const message = validators && validators.isBoolean && validators.isBoolean.errorMsg ? validators.isBoolean.errorMsg : `invalid boolean value`;
    addFieldError(fieldErrors, parent + name, {
      message,
      value,
    });
    return;
  }

  public validateUndefined(name: string, value: any, fieldErrors: FieldErrors, parent = '') {
    if (value === undefined) {
      return undefined;
    }

    const message = 'invalid undefined value';
    addFieldError(fieldErrors, parent + name, {
      message,
      value,
    });
    return;
  }

  public validateArray(name: string, value: any[], fieldErrors: FieldErrors, isBodyParam: boolean, schema?: TsoaRoute.PropertySchema, validators?: ArrayValidator, parent = '') {
    if ((isBodyParam && this.config.bodyCoercion === false && !Array.isArray(value)) || !schema || value === undefined) {
      const message = validators && validators.isArray && validators.isArray.errorMsg ? validators.isArray.errorMsg : `invalid array`;
      addFieldError(fieldErrors, parent + name, {
        message,
        value,
      });
      return;
    }

    // Counted before the elements are validated, so an oversized array is rejected without processing it.
    const itemCount = Array.isArray(value) ? value.length : 1;
    if (validators?.minItems?.value !== undefined && validators.minItems.value > itemCount) {
      addFieldError(fieldErrors, parent + name, {
        message: validators.minItems.errorMsg || `minItems ${validators.minItems.value}`,
        value,
      });
      return;
    }
    if (validators?.maxItems?.value !== undefined && validators.maxItems.value < itemCount) {
      addFieldError(fieldErrors, parent + name, {
        message: validators.maxItems.errorMsg || `maxItems ${validators.maxItems.value}`,
        value,
      });
      return;
    }

    const start = failures;
    const childPath = this.branchMemo.shorten(parent + name) + '.';
    const arrayValue: unknown[] = Array.isArray(value)
      ? value.map((elementValue, index) => this.ValidateParam(schema, elementValue, `$${index}`, fieldErrors, isBodyParam, childPath))
      : [this.ValidateParam(schema, value, '$0', fieldErrors, isBodyParam, childPath)];

    if (failures > start) {
      return;
    }

    if (validators?.uniqueItems && hasDuplicateItems(arrayValue)) {
      addFieldError(fieldErrors, parent + name, {
        message: validators.uniqueItems.errorMsg || `required unique array`,
        value,
      });
      return;
    }
    return arrayValue;
  }

  /** Validates each item against the schema for its position, with the same coercion as an array. */
  public validateTuple(name: string, value: unknown, fieldErrors: FieldErrors, isBodyParam: boolean, tuple: TsoaRoute.TupleSchema | undefined, parent = ''): unknown[] | undefined {
    if (!tuple) {
      throw new Error('internal tsoa error: the generated metadata of a tuple has no item schemas. Please file an issue with tsoa at https://github.com/iffa/tsoa/issues');
    }
    if (value === undefined || (isBodyParam && this.config.bodyCoercion === false && !Array.isArray(value))) {
      addFieldError(fieldErrors, parent + name, { message: 'invalid array', value });
      return;
    }

    const items: unknown[] = Array.isArray(value) ? value : [value];
    const minItems = tuple.minItems ?? tuple.items.length;
    if (items.length < minItems) {
      addFieldError(fieldErrors, parent + name, { message: `minItems ${minItems}`, value });
      return;
    }
    if (!tuple.rest && items.length > tuple.items.length) {
      addFieldError(fieldErrors, parent + name, { message: `maxItems ${tuple.items.length}`, value });
      return;
    }

    const start = failures;
    const childPath = this.branchMemo.shorten(parent + name) + '.';
    const validated: unknown[] = items.map((item, index) => this.ValidateParam(tuple.items[index] ?? tuple.rest!, item, `$${index}`, fieldErrors, isBodyParam, childPath));

    return failures > start ? undefined : validated;
  }

  public validateBuffer(name: string, value: unknown, fieldErrors: FieldErrors, parent = '') {
    if (typeof value === 'string' || Buffer.isBuffer(value)) {
      return Buffer.from(value);
    }
    // Buffer#toJSON produces { type: 'Buffer', data: [...] }
    const bytes = isBufferJson(value) ? value.data : value;
    if (isByteArray(bytes)) {
      return Buffer.from(bytes);
    }
    addFieldError(fieldErrors, parent + name, {
      message: 'invalid buffer value',
      value,
    });
    return;
  }

  public validateUnion(name: string, value: any, fieldErrors: FieldErrors, isBodyParam: boolean, property: TsoaRoute.PropertySchema, parent = ''): any {
    if (!property.subSchemas) {
      throw new Error(
        'internal tsoa error: ' +
          'the metadata that was generated should have had sub schemas since it’s for a union, however it did not. ' +
          'Please file an issue with tsoa at https://github.com/iffa/tsoa/issues',
      );
    }

    // A union often lists its literals first, and one of them wins over every later member.
    const literalCount = value === undefined || property.subSchemas.length <= MAX_WALKED_LITERALS ? 0 : this.getUnionTraits(property).leadingLiterals;
    if (literalCount > MAX_WALKED_LITERALS) {
      const subSchemas = property.subSchemas;
      const literal = literalIndexOf(subSchemas, () => subSchemas.slice(0, literalCount).map(member => member.enums ?? [])).find(value, this.comparesText(value, isBodyParam));
      if (literal !== undefined) {
        return literal;
      }
    }

    // A declared null, directly or through aliases and nested unions, wins over coercive
    // members: `boolean | null` would otherwise coerce null to false.
    if (value === null && this.hasExplicitNull(property)) {
      return null;
    }

    // The union's own validators have to reach each member, but a union rarely carries any,
    // and without them the merged schema is the member itself.
    const unionValidators = property.validators && Object.keys(property.validators).length > 0 ? property.validators : undefined;
    const withUnionValidators = (subSchema: TsoaRoute.PropertySchema) => (unionValidators ? { ...subSchema, validators: { ...unionValidators, ...subSchema.validators } } : subSchema);

    const traits = typeof value === 'object' && value !== null ? this.getUnionTraits(property) : undefined;
    const discriminator = Array.isArray(value) ? undefined : traits?.discriminator;
    const selected = discriminator && this.selectTaggedMember(discriminator, value, parent + name + '.', fieldErrors, isBodyParam);
    if (discriminator && !selected) {
      return;
    }
    if (traits?.nestsBranches && !this.branchMemo.active) {
      return this.validateOnSnapshot(property, name, value, fieldErrors, isBodyParam, parent);
    }
    if (selected) {
      return this.ValidateParam(withUnionValidators(selected), this.cloneForBranch(value), name, fieldErrors, isBodyParam, parent);
    }

    const firstMember = literalCount > MAX_WALKED_LITERALS ? literalCount : 0;
    const subFieldErrors: Array<FieldErrors | undefined> = firstMember ? new Array<undefined>(firstMember).fill(undefined) : [];
    const { visits } = this.branchMemo;
    let best: { value: any; retained: number } | undefined;

    for (let index = firstMember; index < property.subSchemas.length; index++) {
      const subSchema = property.subSchemas[index];
      // The members from here on may meet the nested branches that an earlier one validated.
      if (this.branchMemo.visits > visits) {
        this.branchMemo.recording = true;
      }

      // Most unions list literals, and most literals don't match. Their errors are only made if no member matches.
      if (value !== undefined && isLiteralSchema(subSchema)) {
        const member = this.findEnumMember(value, subSchema.enums, isBodyParam);
        if (member !== undefined) {
          return member;
        }
        subFieldErrors.push(undefined);
        continue;
      }

      const subFieldError: FieldErrors = {};

      const validateableValue = traits ? this.cloneForBranch(value) : value;
      const start = failures;
      const cleanValue = this.ValidateParam(withUnionValidators(subSchema), validateableValue, name, subFieldError, isBodyParam, parent);
      failures = start;
      subFieldErrors.push(subFieldError);

      if (hasFieldErrors(subFieldError)) {
        continue;
      }

      // No other member can keep more of the value: it has no properties, or only literals follow.
      if (!traits || (!best && index === traits.lastObjectMember)) {
        return cleanValue;
      }

      // A member that keeps every property of the value is as good as it gets, so stop.
      // Otherwise keep looking: `Partial<A | B>` distributes into members that TypeScript
      // may order narrowest first, and matching that one silently drops the properties only
      // the wider member declares.
      const retained = this.countRetainedProperties(value, cleanValue);
      if (retained === this.countRetainedProperties(value, value)) {
        return cleanValue;
      }
      if (!best || retained > best.retained) {
        best = { value: cleanValue, retained };
      }
    }

    if (best) {
      return best.value;
    }

    const issues = this.addLiteralErrors(property.subSchemas, subFieldErrors, name, value, isBodyParam, parent);
    this.addSummarizedError(fieldErrors, parent + name, 'Could not match the union against any of the items. Issues: ', issues, value);
    return;
  }

  /** Makes the errors of the literals, as far as the summary shows them. */
  private addLiteralErrors(members: TsoaRoute.PropertySchema[], subFieldErrors: Array<FieldErrors | undefined>, name: string, value: unknown, isBodyParam: boolean, parent: string): FieldErrors[] {
    const start = failures;
    const issues = subFieldErrors.map((subFieldError = {}, index) => {
      if (index < MAX_SUMMARIZED_ERRORS && isLiteralSchema(members[index])) {
        this.ValidateParam(members[index], value, name, subFieldError, isBodyParam, parent);
      }
      return subFieldError;
    });
    failures = start;
    return issues;
  }

  /** Every member requires the tag, so the tag alone decides the member, or the error. */
  private selectTaggedMember({ name, members }: UnionDiscriminator, value: object, parent: string, fieldErrors: FieldErrors, isBodyParam: boolean): TsoaRoute.PropertySchema | undefined {
    const tag = Object.hasOwn(value, name) ? (value as Record<string, any>)[name] : undefined;
    if (tag === undefined) {
      addFieldError(fieldErrors, parent + name, { message: `'${name}' is required` });
      return;
    }
    const selected = members.get(tag);
    if (selected) {
      return selected;
    }
    // Reports an unknown tag, or finds the member of a coerced tag.
    const coerced = this.validateEnum(name, tag, fieldErrors, [...members.keys()], parent, isBodyParam);
    return coerced === undefined ? undefined : members.get(coerced);
  }

  private getUnionTraits(property: TsoaRoute.PropertySchema): UnionTraits {
    let traits = this.unionTraits.get(property);
    if (!traits) {
      const nestsBranches = !!property.subSchemas?.some(member => (member.ref ? isBranchingRef(this.models, member.ref) : canBranch(this.models, member, new Set())));
      const firstOther = property.subSchemas?.findIndex(member => !isLiteralSchema(member)) ?? -1;
      traits = {
        discriminator: this.findUnionDiscriminator(property),
        nestsBranches,
        leadingLiterals: firstOther === -1 ? (property.subSchemas?.length ?? 0) : firstOther,
        lastObjectMember: property.subSchemas?.findLastIndex(member => !isLiteralSchema(member)) ?? -1,
      };
      this.unionTraits.set(property, traits);
    }
    return traits;
  }

  private findUnionDiscriminator(property: TsoaRoute.PropertySchema): UnionDiscriminator | undefined {
    const schemas = property.subSchemas || [];
    const properties = schemas.map(schema => this.getUnionMemberProperties(schema));
    const first = properties[0];
    if (schemas.length > 1 && first && properties.every(props => props !== undefined)) {
      for (const name of Object.keys(first)) {
        const members = new Map<string | number | boolean | null, TsoaRoute.PropertySchema>();
        const tagsEveryMember = properties.every((props, index) => {
          const candidate = props?.[name];
          const tags = candidate?.required ? this.getLiteralMembers(candidate) : undefined;
          if (!tags?.length || tags.some(tag => members.has(tag))) {
            return false;
          }
          tags.forEach(tag => members.set(tag, schemas[index]));
          return true;
        });
        if (tagsEveryMember) {
          return { name, members };
        }
      }
    }
    return undefined;
  }

  private getUnionMemberProperties(schema: TsoaRoute.PropertySchema): Record<string, TsoaRoute.PropertySchema> | undefined {
    if (schema.ref) {
      const model = this.models[schema.ref];
      if (model?.dataType === 'refObject') {
        return model.properties;
      }
      if (model?.dataType === 'refAlias') {
        return this.getUnionMemberProperties(model.type);
      }
    }
    if (schema.dataType === 'intersection') {
      const properties = schema.subSchemas?.map(member => this.getUnionMemberProperties(member));
      return properties?.every(props => props !== undefined) ? Object.assign({}, ...properties) : undefined;
    }
    return schema.nestedProperties;
  }

  private getLiteralMembers(schema: TsoaRoute.PropertySchema): Array<string | number | boolean | null> | undefined {
    if (schema.ref) {
      const model = this.models[schema.ref];
      if (model?.dataType === 'refEnum') {
        return model.enums;
      }
      if (model?.dataType === 'refAlias') {
        return this.getLiteralMembers(model.type);
      }
    }
    return schema.enums;
  }

  /**
   * Whether the union declares null itself, through nested unions or through alias
   * references. Visiting each schema once stops recursive aliases.
   */
  private hasExplicitNull(property: TsoaRoute.PropertySchema): boolean {
    const reachable = new Set([property]);

    for (const schema of reachable) {
      if (schema.dataType === 'enum' && schema.enums?.includes(null)) {
        return true;
      }
      if (schema.dataType === 'union') {
        for (const subSchema of schema.subSchemas ?? []) {
          reachable.add(subSchema);
        }
      } else if (schema.ref) {
        const model = this.models[schema.ref];
        if (model?.dataType === 'refAlias') {
          reachable.add(model.type);
        }
      }
    }

    return false;
  }

  /**
   * How many of the value's own properties survived validation against a union member.
   */
  private countRetainedProperties(value: unknown, cleanValue: unknown): number {
    if (value === null || typeof value !== 'object' || cleanValue === null || typeof cleanValue !== 'object') {
      return 0;
    }

    const known = this.branchMemo.retained?.get(cleanValue);
    if (known?.source === value) {
      return known.count;
    }

    let retained = 0;
    for (const [key, child] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(cleanValue, key)) {
        retained += 1 + this.countRetainedProperties(child, (cleanValue as Record<string, unknown>)[key]);
      }
    }
    // Counting a few properties again is cheaper than remembering them.
    if (this.branchMemo.active && retained > 16) {
      this.branchMemo.retained ??= new Map();
      this.branchMemo.retained.set(cleanValue, { source: value, count: retained });
    }
    return retained;
  }

  public validateIntersection(name: string, value: any, fieldErrors: FieldErrors, isBodyParam: boolean, subSchemas: TsoaRoute.PropertySchema[] | undefined, parent = ''): any {
    if (!subSchemas) {
      throw new Error(
        'internal tsoa error: ' +
          'the metadata that was generated should have had sub schemas since it’s for a intersection, however it did not. ' +
          'Please file an issue with tsoa at https://github.com/iffa/tsoa/issues',
      );
    }

    if (typeof value === 'object' && value !== null) {
      if (!this.branchMemo.active) {
        return this.validateOnSnapshot({ dataType: 'intersection', subSchemas }, name, value, fieldErrors, isBodyParam, parent);
      }
      // Every part and combination validates the value again.
      this.branchMemo.recording = true;
    }

    const subFieldErrors: FieldErrors[] = [];
    let cleanValues = {};

    subSchemas.forEach(subSchema => {
      const subFieldError: FieldErrors = {};
      const start = failures;
      const cleanValue = this.createChildValidationService({
        noImplicitAdditionalProperties: 'silently-remove-extras',
      }).ValidateParam(subSchema, this.cloneForBranch(value), name, subFieldError, isBodyParam, parent);
      failures = start;
      cleanValues = {
        ...cleanValues,
        // Coercion wraps an object in an array, which puts what is inside it at a second place in the result.
        ...(Array.isArray(cleanValue) && !Array.isArray(value) ? this.deepClone(cleanValue) : cleanValue),
      };
      subFieldErrors.push(subFieldError);
    });

    const filtered = subFieldErrors.filter(hasFieldErrors);

    if (filtered.length > 0) {
      this.addSummarizedError(fieldErrors, parent + name, 'Could not match the intersection against every type. Issues: ', filtered, value);
      return;
    }

    const parts = this.getIndependentParts(subSchemas);
    if (this.config.noImplicitAdditionalProperties === 'ignore') {
      return { ...value, ...cleanValues };
    }

    const validator = this.createChildValidationService({ noImplicitAdditionalProperties: 'ignore' });
    const matches = (modelDefinition: TsoaRoute.RefObjectModelSchema) => {
      const requiredPropError: FieldErrors = {};
      const start = failures;
      // The path only matters for reusing what the parts gave. Without a name, it would change which errors count.
      validator.validateModel({ name, value: this.cloneForBranch(value), modelDefinition, fieldErrors: requiredPropError, isBodyParam, parent: name && parent });
      failures = start;
      return !hasFieldErrors(requiredPropError);
    };

    if (parts && this.matchesParts(parts, value, matches)) {
      return cleanValues;
    }

    const schemas = this.selfIntersectionCombinations(subSchemas.map(subSchema => this.toModelLike(subSchema)));
    const allowsExtras = this.config.noImplicitAdditionalProperties === 'silently-remove-extras';
    if (!parts && schemas.some(schema => matches(schema) && (allowsExtras || this.getExcessPropertiesFor(schema, Object.keys(value)).length === 0))) {
      return cleanValues;
    }

    addFieldError(fieldErrors, parent + name, {
      message: `Could not match intersection against any of the possible combinations: ${JSON.stringify(schemas.map(s => Object.keys(s.properties)))}`,
      value,
    });
    return;
  }

  /** Whether one model of every part matches the value, and together they allow all of its properties. */
  private matchesParts(parts: TsoaRoute.RefObjectModelSchema[][], value: any, matches: (model: TsoaRoute.RefObjectModelSchema) => boolean): boolean {
    if (this.config.noImplicitAdditionalProperties === 'silently-remove-extras') {
      return parts.every(models => models.some(matches));
    }

    const matching = parts.map(models => models.filter(matches));
    if (matching.some(models => models.length === 0)) {
      return false;
    }
    const keys = Object.keys(value);
    const areAllowed = (needed: string[]) => {
      const allowed = matching.map((models, index) => {
        const own = needed.filter(key => parts[index].some(model => propertyNamesOf(model.properties).has(key)));
        return models.some(model => own.every(key => propertyNamesOf(model.properties).has(key))) ? own.length : -1;
      });
      return !allowed.includes(-1) && allowed.reduce((sum, count) => sum + count, 0) === needed.length;
    };
    return areAllowed(keys) || (matching.some(models => models.some(model => model.additionalProperties)) && !keys.includes(PROTOTYPE_KEY));
  }

  /**
   * The models of each part of an intersection, when no two parts declare the same property and none has a schema for
   * additional ones. A combination of such models matches a value exactly when each of them does.
   */
  private getIndependentParts(subSchemas: TsoaRoute.PropertySchema[]): TsoaRoute.RefObjectModelSchema[][] | null {
    let parts = this.independentParts.get(subSchemas);
    if (parts === undefined) {
      let isIndependent = true;
      const collect = (schema: TsoaRoute.PropertySchema): TsoaRoute.RefObjectModelSchema[][] => {
        const model = schema.ref ? this.models[schema.ref] : undefined;
        if (model?.dataType === 'refAlias') {
          return collect(model.type);
        }
        if (schema.ref || schema.nestedProperties || !schema.subSchemas || (schema.dataType !== 'union' && schema.dataType !== 'intersection')) {
          return [this.toModelLike(schema)];
        }
        const members = schema.subSchemas.map(collect);
        if (schema.dataType === 'intersection') {
          return members.flat();
        }
        // A member that is an intersection again can't be split into models.
        isIndependent &&= members.every(({ length }) => length === 1);
        return [members.flat(2)];
      };

      const collected = subSchemas.flatMap(collect);
      const owners = new Map<string, number>();
      collected.forEach((models, part) => {
        for (const { properties, additionalProperties } of models) {
          isIndependent &&= typeof additionalProperties !== 'object';
          for (const property of Object.keys(properties)) {
            isIndependent &&= (owners.get(property) ?? part) === part;
            owners.set(property, part);
          }
        }
      });
      parts = isIndependent && collected.length > 0 ? collected : null;
      this.independentParts.set(subSchemas, parts);
    }
    return parts;
  }

  private toModelLike(schema: TsoaRoute.PropertySchema): TsoaRoute.RefObjectModelSchema[] {
    if (schema.ref) {
      const model = this.models[schema.ref];
      if (model.dataType === 'refObject') {
        return [model];
      } else if (model.dataType === 'refAlias') {
        return [...this.toModelLike(model.type)];
      } else if (model.dataType === 'refEnum') {
        throw new Error(`Can't transform an enum into a model like structure because it does not have properties.`);
      } else {
        return assertNever(model);
      }
    } else if (schema.nestedProperties) {
      return [{ dataType: 'refObject', properties: schema.nestedProperties, additionalProperties: schema.additionalProperties }];
    } else if (schema.subSchemas && schema.dataType === 'intersection') {
      const modelss: TsoaRoute.RefObjectModelSchema[][] = schema.subSchemas.map(subSchema => this.toModelLike(subSchema));

      return this.selfIntersectionCombinations(modelss);
    } else if (schema.subSchemas && schema.dataType === 'union') {
      const modelss: TsoaRoute.RefObjectModelSchema[][] = schema.subSchemas.map(subSchema => this.toModelLike(subSchema));
      return modelss.reduce((acc, models) => [...acc, ...models], []);
    } else {
      // There are no properties to check for excess here.
      return [{ dataType: 'refObject', properties: {}, additionalProperties: false }];
    }
  }

  /**
   * combine all schemas once, ignoring order ie
   * input: [[value1], [value2]] should be [[value1, value2]]
   * not [[value1, value2],[value2, value1]]
   * and
   * input: [[value1, value2], [value3, value4], [value5, value6]] should be [
   *   [value1, value3, value5],
   *   [value1, value3, value6],
   *   [value1, value4, value5],
   *   [value1, value4, value6],
   *   [value2, value3, value5],
   *   [value2, value3, value6],
   *   [value2, value4, value5],
   *   [value2, value4, value6],
   * ]
   * @param modelSchemass
   */
  private selfIntersectionCombinations(modelSchemass: TsoaRoute.RefObjectModelSchema[][]): TsoaRoute.RefObjectModelSchema[] {
    const res: TsoaRoute.RefObjectModelSchema[] = [];
    // Picks one schema from each sub-array
    const combinations = this.getAllCombinations(modelSchemass);

    for (const combination of combinations) {
      // Combine all schemas of this combination
      let currentCollector = { ...combination[0] };
      for (let subSchemaIdx = 1; subSchemaIdx < combination.length; subSchemaIdx++) {
        currentCollector = { ...this.combineProperties(currentCollector, combination[subSchemaIdx]) };
      }
      res.push(currentCollector);
    }
    return res;
  }

  private getAllCombinations<T>(arrays: T[][]): T[][] {
    function combine(current: T[], index: number) {
      if (index === arrays.length) {
        result.push(current.slice());
        return;
      }

      for (let i = 0; i < arrays[index].length; i++) {
        current.push(arrays[index][i]);
        combine(current, index + 1);
        current.pop();
      }
    }

    const result: T[][] = [];
    combine([], 0);
    return result;
  }

  private combineProperties(a: TsoaRoute.RefObjectModelSchema, b: TsoaRoute.RefObjectModelSchema): TsoaRoute.RefObjectModelSchema {
    return { dataType: 'refObject', properties: { ...a.properties, ...b.properties }, additionalProperties: a.additionalProperties || b.additionalProperties || false };
  }

  private getExcessPropertiesFor(modelDefinition: TsoaRoute.RefObjectModelSchema, properties: string[]): string[] {
    if (this.config.noImplicitAdditionalProperties === 'ignore') {
      return [];
    }

    const modelProperties = propertyNamesOf(modelDefinition.properties);
    const excessProperties = properties.filter(property => !modelProperties.has(property));
    return modelDefinition.additionalProperties ? excessProperties.filter(property => property === PROTOTYPE_KEY) : excessProperties;
  }

  public validateModel(input: { name: string; value: any; modelDefinition: TsoaRoute.ModelSchema; fieldErrors: FieldErrors; isBodyParam: boolean; parent?: string }): any {
    const { name, modelDefinition, fieldErrors, isBodyParam, parent = '' } = input;
    let { value } = input;
    const start = failures;

    if (modelDefinition) {
      if (modelDefinition.dataType === 'refEnum') {
        return this.validateEnum(name, value, fieldErrors, modelDefinition.enums, parent, isBodyParam);
      }

      if (modelDefinition.dataType === 'refAlias') {
        return this.ValidateParam(modelDefinition.type, value, name, fieldErrors, isBodyParam, parent);
      }

      const fieldPath = this.branchMemo.shorten(parent + name);

      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        addFieldError(fieldErrors, fieldPath, {
          message: `invalid object`,
          value,
        });
        return;
      }

      value = this.writable(value);
      const properties = modelDefinition.properties || {};
      const keysOnPropertiesModelDefinition = propertyNamesOf(properties);

      const childPath = fieldPath ? fieldPath + '.' : '';

      for (const [key, property] of propertyEntriesOf(properties)) {
        const validatedParam = this.ValidateParam(property, value[key], key, fieldErrors, isBodyParam, childPath);

        // Add value from validator if it's not undefined or if value is required and unfedined is valid type
        if (validatedParam !== undefined || (property.dataType === 'undefined' && property.required)) {
          value[key] = validatedParam;
        }
      }

      // Only keys read off the value reach this, and a key the loop above added is a model
      // property, so belonging to the value no longer has to be checked.
      const isAnExcessProperty = (objectKeyThatMightBeExcess: string) => !keysOnPropertiesModelDefinition.has(objectKeyThatMightBeExcess);

      const additionalProperties = modelDefinition.additionalProperties;
      const propHandling = this.config.noImplicitAdditionalProperties;

      const rejectExcessProperty = (key: string) => {
        if (propHandling === 'throw-on-extras') {
          addFieldError(fieldErrors, `${fieldPath}.${shortenPath(key)}`, {
            message: `"${key}" is an excess property and therefore is not allowed`,
            value: key,
          });
        } else if (propHandling === 'silently-remove-extras') {
          delete value[key];
        } else if (propHandling !== 'ignore') {
          assertNever(propHandling);
        }
      };

      // An own "__proto__" key is never an allowed additional property: any later assignment
      // or Object.assign of the validated value would make it the target's prototype.
      if (additionalProperties !== false && Object.prototype.hasOwnProperty.call(value, PROTOTYPE_KEY) && isAnExcessProperty(PROTOTYPE_KEY)) {
        rejectExcessProperty(PROTOTYPE_KEY);
      }

      if (additionalProperties === true || isDefaultForAdditionalPropertiesAllowed(additionalProperties)) {
        // then don't validate any of the additional properties
      } else if (additionalProperties === false) {
        if (propHandling !== 'ignore') {
          const keys = Object.keys(value);

          for (let index = 0; index < keys.length; index++) {
            const key = keys[index];
            if (isAnExcessProperty(key)) {
              rejectExcessProperty(key);
            }
          }
        }
      } else {
        Object.keys(value).forEach((key: string) => {
          if (isAnExcessProperty(key) && (key !== PROTOTYPE_KEY || propHandling === 'ignore')) {
            const validatedValue = this.ValidateParam(additionalProperties, value[key], shortenPath(key), fieldErrors, isBodyParam, childPath);
            // Add value from validator if it's not undefined or if value is required and unfedined is valid type
            if (validatedValue !== undefined || (additionalProperties.dataType === 'undefined' && additionalProperties.required)) {
              value[key] = validatedValue;
            } else {
              addFieldError(fieldErrors, `${fieldPath}.${shortenPath(key)}`, {
                message: `No matching model found in additionalProperties to validate ${key}`,
                value: key,
              });
            }
          }
        });
      }
    }

    if (failures > start) {
      return;
    }

    return value;
  }

  /**
   * Creates a new ValidationService instance with specific configuration
   * @param overrides Configuration overrides
   * @returns New ValidationService instance
   */
  private createChildValidationService(overrides: Partial<AdditionalProps> = {}): ValidationService {
    return new ValidationService(this.models, { ...this.config, ...overrides }, this.refRecursionGuard, this.branchMemo, this.unionTraits, this.independentParts);
  }

  /** Validates against a union or intersection whose branches, at any depth, all read one copy of the value. */
  private validateOnSnapshot(schema: TsoaRoute.PropertySchema, name: string, value: object, fieldErrors: FieldErrors, isBodyParam: boolean, parent: string): unknown {
    const memo = this.branchMemo;
    const snapshot = this.cloneForBranch(value);
    memo.source = value;
    memo.snapshot = snapshot;
    memo.active = true;
    try {
      return this.ValidateParam(schema, value, name, fieldErrors, isBodyParam, parent);
    } finally {
      // Only assignments: a call could fail here after the stack has overflowed.
      memo.active = false;
      memo.recording = false;
      memo.source = undefined;
      memo.snapshot = undefined;
      memo.outcomes = undefined;
      memo.retained = undefined;
      memo.shortened = undefined;
    }
  }

  /** The object that a validator may change: a shallow copy of a node of the snapshot, or the value itself outside of one. */
  private writable<T extends object>(value: T): T {
    if (!this.branchMemo.active) {
      return value;
    }
    return value instanceof Date || value instanceof RegExp || Buffer.isBuffer(value) ? this.deepClone(value) : { ...value };
  }

  /** Clones a value for a union or intersection branch, so the recursion guard still recognizes the value it copies. */
  private cloneForBranch<T>(value: T): T {
    if (this.branchMemo.active) {
      return value === this.branchMemo.source ? (this.branchMemo.snapshot as T) : value;
    }
    const clone = this.deepClone(value);
    // Only a value that is being validated against a ref can be found again.
    if (this.refRecursionGuard.isActive(value)) {
      this.refRecursionGuard.registerBranchClone(clone, value);
    }
    return clone;
  }

  /**
   * Deep clones an object without using JSON.stringify/parse to avoid:
   * 1. Loss of undefined values
   * 2. Loss of functions
   * 3. Conversion of dates to strings
   * 4. Exponential escaping issues with nested objects
   */
  private deepClone<T>(obj: T): T {
    // Fast path for primitives
    if (obj === null || obj === undefined) {
      return obj;
    }

    const type = typeof obj;
    if (type !== 'object') {
      return obj;
    }

    // Handle built-in object types
    if (obj instanceof Date) {
      return new Date(obj.getTime()) as any;
    }

    if (obj instanceof RegExp) {
      return new RegExp(obj.source, obj.flags) as any;
    }

    if (obj instanceof Array) {
      const cloneArr: any[] = new Array(obj.length);
      for (let i = 0; i < obj.length; i++) {
        cloneArr[i] = this.deepClone(obj[i]);
      }
      return cloneArr as any;
    }

    if (Buffer && obj instanceof Buffer) {
      return Buffer.from(obj) as any;
    }

    // Handle plain objects. Assigning an own "__proto__" key would replace the clone's prototype.
    const cloneObj: any = {};
    for (const key in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        const cloned = this.deepClone(obj[key]);
        if (key === PROTOTYPE_KEY) {
          Object.defineProperty(cloneObj, key, { value: cloned, enumerable: true, writable: true, configurable: true });
        } else {
          cloneObj[key] = cloned;
        }
      }
    }
    return cloneObj;
  }

  /**
   * Adds a summarized error to the fieldErrors object
   * @param fieldErrors The errors object to add to
   * @param errorKey The key for the error
   * @param prefix The error message prefix
   * @param subErrors Array of sub-errors to summarize
   * @param value The value that failed validation
   */
  private addSummarizedError(fieldErrors: FieldErrors, errorKey: string, prefix: string, subErrors: FieldErrors[], value: any): void {
    const maxErrorLength = this.config.maxValidationErrorSize ? this.config.maxValidationErrorSize - prefix.length : undefined;

    addFieldError(fieldErrors, errorKey, {
      message: `${prefix}${this.summarizeValidationErrors(subErrors, maxErrorLength)}`,
      value: this.truncateErrorValue(value),
    });
  }

  /**
   * Replaces a value whose string or JSON form exceeds the error size limit with a truncated string
   */
  private truncateErrorValue(value: unknown): unknown {
    const maxLength = this.config.maxValidationErrorSize || 1000;
    let serialized: string | undefined;
    try {
      serialized = typeof value === 'string' ? value : JSON.stringify(value);
    } catch {
      return value;
    }
    if (serialized === undefined || serialized.length <= maxLength) {
      return value;
    }
    return `${serialized.substring(0, maxLength)}...`;
  }

  /**
   * Summarizes validation errors to prevent extremely large error messages
   * @param errors Array of field errors from union/intersection validation
   * @param maxLength Maximum length of the summarized message
   * @returns Summarized error message
   */
  private summarizeValidationErrors(errors: FieldErrors[], maxLength?: number): string {
    const effectiveMaxLength = maxLength || this.config.maxValidationErrorSize || 1000;

    // If there are no errors, return empty
    if (errors.length === 0) {
      return '[]';
    }

    // Start with a count of total errors
    const errorCount = errors.length;
    const summary: string[] = [];

    // Try to include first few errors
    let currentLength = 0;
    let includedErrors = 0;

    // Calculate the size of the suffix if we need to truncate
    const truncatedSuffix = `,...and ${errorCount} more errors]`;
    const reservedSpace = truncatedSuffix.length + 10; // +10 for safety margin

    for (const error of errors.slice(0, MAX_SUMMARIZED_ERRORS)) {
      const errorStr = JSON.stringify(error);
      const projectedLength = currentLength + errorStr.length + (summary.length > 0 ? 1 : 0) + 2; // +1 for comma if not first, +2 for brackets

      if (projectedLength + reservedSpace < effectiveMaxLength) {
        summary.push(errorStr);
        currentLength = projectedLength;
        includedErrors++;
      } else {
        break;
      }
    }

    // Build final message
    if (includedErrors < errorCount) {
      const result = `[${summary.join(',')},...and ${errorCount - includedErrors} more errors]`;
      // Make sure we don't exceed the limit
      if (result.length > effectiveMaxLength) {
        // If still too long, remove the last error and try again
        if (summary.length > 0) {
          summary.pop();
          includedErrors--;
          return `[${summary.join(',')},...and ${errorCount - includedErrors} more errors]`;
        }
      }
      return result;
    } else {
      return `[${summary.join(',')}]`;
    }
  }
}

export interface IntegerValidator {
  isInt?: { errorMsg?: string };
  isLong?: { errorMsg?: string };
  minimum?: { value: number; errorMsg?: string };
  maximum?: { value: number; errorMsg?: string };
  exclusiveMinimum?: { value: number; errorMsg?: string };
  exclusiveMaximum?: { value: number; errorMsg?: string };
}

export interface FloatValidator {
  isFloat?: { errorMsg?: string };
  isDouble?: { errorMsg?: string };
  minimum?: { value: number; errorMsg?: string };
  maximum?: { value: number; errorMsg?: string };
  exclusiveMinimum?: { value: number; errorMsg?: string };
  exclusiveMaximum?: { value: number; errorMsg?: string };
}

export interface DateValidator {
  isDate?: { errorMsg?: string };
  minDate?: { value: string; errorMsg?: string };
  maxDate?: { value: string; errorMsg?: string };
}

export interface DateTimeValidator {
  isDateTime?: { errorMsg?: string };
  minDate?: { value: string; errorMsg?: string };
  maxDate?: { value: string; errorMsg?: string };
}

export interface StringValidator {
  isString?: { errorMsg?: string };
  minLength?: { value: number; errorMsg?: string };
  maxLength?: { value: number; errorMsg?: string };
  pattern?: { value: string; errorMsg?: string };
  title?: { value: string; errorMsg?: string };
}

export interface BooleanValidator {
  isBoolean?: { errorMsg?: string };
}

export interface ArrayValidator {
  isArray?: { errorMsg?: string };
  minItems?: { value: number; errorMsg?: string };
  maxItems?: { value: number; errorMsg?: string };
  uniqueItems?: { errorMsg?: string };
}

export type Validator = IntegerValidator | FloatValidator | DateValidator | DateTimeValidator | StringValidator | BooleanValidator | ArrayValidator;

export interface FieldErrors {
  [name: string]: { message: string; value?: any };
}

export interface Exception extends Error {
  status: number;
}

export class ValidateError extends Error implements Exception {
  public status = 400;
  public name = 'ValidateError';

  constructor(
    public fields: FieldErrors,
    public message: string,
  ) {
    super(message);
    Object.setPrototypeOf(this, ValidateError.prototype);
  }
}
