import { ExtendedSpecConfig } from '../cli';
import { Tsoa, assertNever, Swagger } from '@iffa/tsoa-runtime';
import handlebars from 'handlebars';
import { GenerateMetadataError } from '../metadataGeneration/exceptions';
import { shouldIncludeValidatorInSchema } from '../utils/validatorUtils';

/** The schema keywords a validator can contribute, and nothing else. */
export type ValidatorSchema = Partial<Pick<Swagger.BaseSchema, Tsoa.SchemaValidatorKey>>;

export abstract class SpecGenerator {
  constructor(
    protected readonly metadata: Tsoa.Metadata,
    protected readonly config: ExtendedSpecConfig,
  ) {}

  /**
   * The schema keywords a set of validators contributes. Up to OpenAPI 3.0 an exclusive
   * bound is a boolean modifier on `minimum`/`maximum`, so `@exclusiveMinimum 3` becomes
   * `minimum: 3, exclusiveMinimum: true` and cannot be combined with `@minimum`. OpenAPI 3.1
   * carries the bound as a number of its own; SpecGenerator31 overrides this.
   */
  protected buildValidatorSchema(validators: Tsoa.Validators, name: string): ValidatorSchema {
    const exclusiveBounds = [
      { exclusive: 'exclusiveMinimum', inclusive: 'minimum' },
      { exclusive: 'exclusiveMaximum', inclusive: 'maximum' },
    ] as const;

    for (const bound of exclusiveBounds) {
      if (validators[bound.exclusive] !== undefined && validators[bound.inclusive] !== undefined) {
        throw new GenerateMetadataError(
          `'${name}' uses both @${bound.inclusive} and @${bound.exclusive}, which ${this.specVersionName} cannot express because @${bound.exclusive} is a modifier on ${bound.inclusive}. Use one of them, or target OpenAPI 3.1.`,
        );
      }
    }

    const schema: Record<string, unknown> = {};

    for (const key of Object.keys(validators).filter(shouldIncludeValidatorInSchema)) {
      const bound = exclusiveBounds.find(candidate => candidate.exclusive === key);
      if (bound) {
        schema[bound.inclusive] = validators[key]!.value;
        schema[key] = true;
      } else {
        schema[key] = validators[key]!.value;
      }
    }

    // A validator's value is unknown by construction; the schema keys it fills are the ones
    // shouldIncludeValidatorInSchema admits, all of which BaseSchema declares.
    return schema;
  }

  protected abstract get specVersionName(): string;

  protected buildAdditionalProperties(type: Tsoa.Type) {
    return this.getSwaggerType(type);
  }

  /**
   * The models to describe: all of them except the ones only `@Hidden` methods and parameters use.
   * The metadata keeps those, because hidden routes are still generated and validated.
   */
  protected getDocumentedReferenceTypes(): Tsoa.ReferenceType[] {
    const hidden: Tsoa.Type[] = [];
    const visible: Tsoa.Type[] = [];
    for (const method of this.metadata.controllers.flatMap(controller => controller.methods)) {
      const target = method.isHidden ? hidden : visible;
      target.push(method.type, ...method.responses.flatMap(({ schema, headers }) => [schema, headers]).filter(type => type !== undefined));
      for (const parameter of method.parameters) {
        (parameter.isHidden ? hidden : target).push(parameter.type);
      }
    }

    const referenceTypes = Object.values(this.metadata.referenceTypeMap);
    const usedByHidden = this.collectReferenceNames(hidden);
    const documented = this.collectReferenceNames([...visible, ...referenceTypes.filter(({ refName }) => !usedByHidden.has(refName))]);
    return referenceTypes.filter(({ refName }) => documented.has(refName));
  }

  /** The names of the models that `types` use, directly or through other types. */
  private collectReferenceNames(types: Tsoa.Type[]): Set<string> {
    const names = new Set<string>();
    const visit = (type: Tsoa.Type): void => {
      if (type.dataType === 'refObject' || type.dataType === 'refEnum' || type.dataType === 'refAlias') {
        if (names.has(type.refName)) {
          return;
        }
        names.add(type.refName);
        type = this.metadata.referenceTypeMap[type.refName] ?? type;
      }

      if (type.dataType === 'refObject' || type.dataType === 'nestedObjectLiteral') {
        type.properties.forEach(property => visit(property.type));
        if (type.additionalProperties) {
          visit(type.additionalProperties);
        }
      } else if (type.dataType === 'refAlias') {
        visit(type.type);
      } else if (type.dataType === 'array') {
        visit(type.elementType);
      } else if (type.dataType === 'union' || type.dataType === 'intersection') {
        type.types.forEach(visit);
      } else if (type.dataType === 'tuple') {
        type.types.forEach(visit);
        if (type.restType) {
          visit(type.restType);
        }
      }
    };
    types.forEach(visit);
    return names;
  }

  private operationIdTemplate?: ReturnType<typeof handlebars.compile>;

  protected buildOperationIdTemplate(inlineTemplate: string) {
    handlebars.registerHelper('titleCase', (value: string) => (value ? value.charAt(0).toUpperCase() + value.slice(1) : value));
    handlebars.registerHelper('replace', (subject: string, searchValue: string, withValue = '') => (subject ? subject.replace(searchValue, withValue) : subject));
    return handlebars.compile(inlineTemplate, { noEscape: true });
  }

  protected getOperationId(controllerName: string, method: Tsoa.Method) {
    this.operationIdTemplate ??= this.buildOperationIdTemplate(this.config.operationIdTemplate ?? '{{titleCase method.name}}');
    return this.operationIdTemplate({
      method,
      controllerName,
    });
  }

  public throwIfNotDataFormat(strToTest: string): Swagger.DataFormat {
    const guiltyUntilInnocent = strToTest as Swagger.DataFormat;
    if (
      guiltyUntilInnocent === 'int32' ||
      guiltyUntilInnocent === 'int64' ||
      guiltyUntilInnocent === 'float' ||
      guiltyUntilInnocent === 'double' ||
      guiltyUntilInnocent === 'byte' ||
      guiltyUntilInnocent === 'binary' ||
      guiltyUntilInnocent === 'date' ||
      guiltyUntilInnocent === 'date-time' ||
      guiltyUntilInnocent === 'password'
    ) {
      return guiltyUntilInnocent;
    } else {
      return assertNever(guiltyUntilInnocent);
    }
  }

  public throwIfNotDataType(strToTest: string): Swagger.DataType {
    const guiltyUntilInnocent = strToTest as Swagger.DataType;
    if (
      guiltyUntilInnocent === 'array' ||
      guiltyUntilInnocent === 'boolean' ||
      guiltyUntilInnocent === 'integer' ||
      guiltyUntilInnocent === 'file' ||
      guiltyUntilInnocent === 'number' ||
      guiltyUntilInnocent === 'object' ||
      guiltyUntilInnocent === 'string' ||
      guiltyUntilInnocent === 'undefined'
    ) {
      return guiltyUntilInnocent;
    } else {
      return assertNever(guiltyUntilInnocent);
    }
  }

  protected getSwaggerType(type: Tsoa.Type, title?: string): Swagger.BaseSchema {
    if (type.dataType === 'never') {
      return { not: {} };
    } else if (type.dataType === 'void' || type.dataType === 'undefined') {
      return this.getSwaggerTypeForVoid(type.dataType);
    } else if (type.dataType === 'refEnum' || type.dataType === 'refObject' || type.dataType === 'refAlias') {
      return this.getSwaggerTypeForReferenceType(type);
    } else if (
      type.dataType === 'any' ||
      type.dataType === 'binary' ||
      type.dataType === 'boolean' ||
      type.dataType === 'buffer' ||
      type.dataType === 'byte' ||
      type.dataType === 'date' ||
      type.dataType === 'datetime' ||
      type.dataType === 'double' ||
      type.dataType === 'float' ||
      type.dataType === 'file' ||
      type.dataType === 'integer' ||
      type.dataType === 'long' ||
      type.dataType === 'object' ||
      type.dataType === 'string'
    ) {
      return this.getSwaggerTypeForPrimitiveType(type.dataType);
    } else if (type.dataType === 'array') {
      return this.getSwaggerTypeForArrayType(type, title);
    } else if (type.dataType === 'enum') {
      return this.getSwaggerTypeForEnumType(type, title);
    } else if (type.dataType === 'union') {
      return this.getSwaggerTypeForUnionType(type, title);
    } else if (type.dataType === 'intersection') {
      return this.getSwaggerTypeForIntersectionType(type, title);
    } else if (type.dataType === 'nestedObjectLiteral') {
      return this.getSwaggerTypeForObjectLiteral(type, title);
    } else if (type.dataType === 'tuple') {
      throw new Error('Tuple types are only supported in OpenAPI 3.1+');
    } else {
      return assertNever(type);
    }
  }

  protected abstract getSwaggerTypeForUnionType(type: Tsoa.UnionType, title?: string): Swagger.BaseSchema;

  protected abstract getSwaggerTypeForIntersectionType(type: Tsoa.IntersectionType, title?: string): Swagger.BaseSchema;

  protected abstract buildProperties(properties: Tsoa.Property[]): { [propertyName: string]: Swagger.Schema3 } | { [propertyName: string]: Swagger.Schema31 };

  public getSwaggerTypeForObjectLiteral(objectLiteral: Tsoa.NestedObjectLiteralType, title?: string): Swagger.BaseSchema {
    const properties = this.buildProperties(objectLiteral.properties);

    // Under 'ignore' extras are the implicit default, so the schema leaves the keyword out.
    const additionalProperties = objectLiteral.additionalProperties
      ? this.getSwaggerType(objectLiteral.additionalProperties)
      : this.config.noImplicitAdditionalProperties === 'ignore'
        ? undefined
        : false;

    const required = objectLiteral.properties.filter(prop => this.isRequiredWithoutDefault(prop) && !this.hasUndefined(prop)).map(prop => prop.name);

    // An empty list required: [] is not valid.
    // If all properties are optional, do not specify the required keyword.
    return {
      ...(title && { title }),
      properties,
      ...(additionalProperties !== undefined && { additionalProperties }),
      ...(required && required.length && { required }),
      type: 'object',
    };
  }

  protected getSwaggerTypeForReferenceType(_referenceType: Tsoa.ReferenceType): Swagger.BaseSchema {
    return {
      // Don't set additionalProperties value here since it will be set within the $ref's model when that $ref gets created
    };
  }

  protected getSwaggerTypeForVoid(_dataType: 'void' | 'undefined'): Swagger.BaseSchema {
    // Described here: https://swagger.io/docs/specification/describing-responses/#empty
    const voidSchema = {
      // isn't allowed to have additionalProperties at all (meaning not a boolean or object)
    };
    return voidSchema;
  }

  protected determineImplicitAdditionalPropertiesValue = (): boolean => {
    if (this.config.noImplicitAdditionalProperties === 'silently-remove-extras') {
      return false;
    } else if (this.config.noImplicitAdditionalProperties === 'throw-on-extras') {
      return false;
    } else if (this.config.noImplicitAdditionalProperties === 'ignore') {
      return true;
    } else {
      return assertNever(this.config.noImplicitAdditionalProperties);
    }
  };

  protected getSwaggerTypeForPrimitiveType(dataType: Tsoa.PrimitiveTypeLiteral): Swagger.BaseSchema {
    if (dataType === 'object') {
      if (process.env.NODE_ENV !== 'tsoa_test') {
        console.warn(`The type Object is discouraged. Please consider using an interface such as:
          export interface IStringToStringDictionary {
            [key: string]: string;
          }
          // or
          export interface IRecordOfAny {
            [key: string]: any;
          }
        `);
      }
    }

    const map: Record<Tsoa.PrimitiveTypeLiteral, Swagger.BaseSchema> = {
      any: {
        // While the any type is discouraged, it does explicitly allows anything, so it should always allow additionalProperties
        additionalProperties: true,
      },
      binary: { type: 'string', format: 'binary' },
      boolean: { type: 'boolean' },
      buffer: { type: 'string', format: 'byte' },
      byte: { type: 'string', format: 'byte' },
      date: { type: 'string', format: 'date' },
      datetime: { type: 'string', format: 'date-time' },
      double: { type: 'number', format: 'double' },
      file: { type: 'file' },
      float: { type: 'number', format: 'float' },
      integer: { type: 'integer', format: 'int32' },
      long: { type: 'integer', format: 'int64' },
      object: {
        additionalProperties: this.determineImplicitAdditionalPropertiesValue(),
        type: 'object',
      },
      string: { type: 'string' },
    };

    return map[dataType];
  }

  protected getSwaggerTypeForArrayType(arrayType: Tsoa.ArrayType, title?: string): Swagger.BaseSchema {
    return {
      items: this.getSwaggerType(arrayType.elementType, title),
      type: 'array',
    };
  }

  protected determineTypesUsedInEnum(anEnum: Array<string | number | boolean | null>) {
    const typesUsedInEnum = anEnum.reduce((theSet, curr) => {
      const typeUsed = curr === null ? 'number' : (typeof curr as 'string' | 'number' | 'boolean');
      theSet.add(typeUsed);
      return theSet;
    }, new Set<'string' | 'number' | 'boolean'>());

    return typesUsedInEnum;
  }

  protected abstract getSwaggerTypeForEnumType(enumType: Tsoa.EnumType, title?: string): Swagger.Schema3;

  protected hasUndefined(property: Tsoa.Property): boolean {
    return property.type.dataType === 'undefined' || (property.type.dataType === 'union' && property.type.types.some(type => type.dataType === 'undefined'));
  }

  protected queriesPropertyToQueryParameter(property: Tsoa.Property): Tsoa.Parameter {
    return {
      parameterName: property.name,
      example: [property.example as any],
      description: property.description,
      extensions: property.extensions,
      format: property.format,
      in: 'query',
      name: property.name,
      required: this.isRequiredWithoutDefault(property),
      type: property.type,
      default: property.default,
      validators: property.validators,
      deprecated: property.deprecated,
      title: property.title,
    };
  }

  protected isRequiredWithoutDefault(prop: Tsoa.Property | Tsoa.Parameter): boolean | undefined {
    return prop.required && prop.default == null;
  }
}
