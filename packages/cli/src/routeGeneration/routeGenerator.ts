import * as path from 'path';
import { ExtendedRoutesConfig } from '../cli';
import { Tsoa, TsoaRoute, assertNever } from '@iffa/tsoa-runtime';
import { isRefType } from '../utils/internalTypeGuards';
import { convertBracesPathParams, normalisePath } from '../utils/pathUtils';
import { fsExists, fsReadFile } from '../utils/fs';
import { compareRoutePaths } from '../utils/routePaths';

export abstract class AbstractRouteGenerator<Config extends ExtendedRoutesConfig> {
  constructor(
    protected readonly metadata: Tsoa.Metadata,
    protected readonly options: Config,
  ) {}

  /**
   * Generate Express routes.
   */
  public abstract GenerateRoutes(): Promise<void>;

  public buildModels(): TsoaRoute.Models {
    const models = {} as TsoaRoute.Models;

    Object.keys(this.metadata.referenceTypeMap).forEach(name => {
      const referenceType = this.metadata.referenceTypeMap[name];

      let model: TsoaRoute.ModelSchema;
      if (referenceType.dataType === 'refEnum') {
        const refEnumModel: TsoaRoute.RefEnumModelSchema = {
          dataType: 'refEnum',
          enums: referenceType.enums,
        };
        model = refEnumModel;
      } else if (referenceType.dataType === 'refObject') {
        const propertySchemaDictionary: TsoaRoute.RefObjectModelSchema['properties'] = {};
        referenceType.properties.forEach(property => {
          propertySchemaDictionary[property.name] = this.buildPropertySchema(property);
        });

        const refObjModel: TsoaRoute.RefObjectModelSchema = {
          dataType: 'refObject',
          properties: propertySchemaDictionary,
        };
        if (referenceType.additionalProperties) {
          refObjModel.additionalProperties = this.buildProperty(referenceType.additionalProperties);
        } else if (this.options.noImplicitAdditionalProperties !== 'ignore') {
          refObjModel.additionalProperties = false;
        } else {
          // Since Swagger allows "excess properties" (to use a TypeScript term) by default
          refObjModel.additionalProperties = true;
        }
        model = refObjModel;
      } else if (referenceType.dataType === 'refAlias') {
        const refType: TsoaRoute.RefTypeAliasModelSchema = {
          dataType: 'refAlias',
          type: {
            ...this.buildProperty(referenceType.type),
            validators: referenceType.validators,
            default: referenceType.default,
          },
        };
        model = refType;
      } else {
        model = assertNever(referenceType);
      }

      models[name] = model;
    });
    return models;
  }

  /**
   * The models that request parameters can reach. Requests are validated against these. The rest
   * describe responses, which only the spec needs. A `ref` counts wherever it is in a schema,
   * because the runtime doesn't validate a value whose model is missing.
   */
  private buildRequestModels(parameters: TsoaRoute.ParameterSchema[]): TsoaRoute.Models {
    const models = this.buildModels();
    const reached = new Set<string>();

    const visit = (value: unknown) => {
      if (typeof value !== 'object' || value === null) {
        return;
      }
      if ('ref' in value && typeof value.ref === 'string') {
        reached.add(value.ref);
      }
      Object.values(value).forEach(child => visit(child));
    };

    visit(parameters);
    // Models found on the way join the set and are visited too, each once.
    for (const name of reached) {
      visit(models[name]);
    }

    return Object.fromEntries(Object.entries(models).filter(([name]) => reached.has(name)));
  }

  protected pathTransformer(path: string): string {
    return convertBracesPathParams(path);
  }

  protected buildContext() {
    const authenticationModule = this.options.authenticationModule ? this.getRelativeImportPath(this.options.authenticationModule) : undefined;
    const normalisedBasePath = normalisePath(this.options.basePath as string, '/');

    const context = {
      authenticationModule,
      basePath: normalisedBasePath,
      controllers: this.metadata.controllers.map(controller => {
        const normalisedControllerPath = this.pathTransformer(normalisePath(controller.path, '/'));

        return {
          actions: controller.methods.map(method => {
            const parameterObjs: { [name: string]: TsoaRoute.ParameterSchema } = {};
            method.parameters.forEach(parameter => {
              parameterObjs[parameter.parameterName] = this.buildParameterSchema(parameter);
            });
            const normalisedMethodPath = this.pathTransformer(normalisePath(method.path, '/'));

            const normalisedFullPath = normalisePath(`${normalisedBasePath}${normalisedControllerPath}${normalisedMethodPath}`, '/', '', false);

            const uploadFilesWithDifferentFieldParameter = method.parameters.filter(
              parameter => parameter.type.dataType === 'file' || (parameter.type.dataType === 'array' && parameter.type.elementType.dataType === 'file'),
            );
            return {
              fullPath: normalisedFullPath,
              method: method.method.toLowerCase(),
              name: method.name,
              parameters: parameterObjs,
              path: normalisedMethodPath,
              uploadFile: uploadFilesWithDifferentFieldParameter.length > 0,
              uploadFileName: uploadFilesWithDifferentFieldParameter.map(parameter => ({
                name: parameter.name,
                maxCount: parameter.type.dataType === 'file' ? 1 : undefined,
                multiple: parameter.type.dataType === 'array' && parameter.type.elementType.dataType === 'file',
              })),
              security: method.security,
              successStatus: method.successStatus ? method.successStatus : 'undefined',
            };
          }),
          modulePath: this.getRelativeImportPath(controller.location),
          name: controller.name,
          path: normalisedControllerPath,
        };
      }),
      environment: process.env,
      minimalSwaggerConfig: { noImplicitAdditionalProperties: this.options.noImplicitAdditionalProperties, bodyCoercion: this.options.bodyCoercion },
      useFileUploads: this.metadata.controllers.some(controller =>
        controller.methods.some(
          method =>
            !!method.parameters.find(parameter => {
              if (parameter.type.dataType === 'file') {
                return true;
              } else if (parameter.type.dataType === 'array' && parameter.type.elementType.dataType === 'file') {
                return true;
              }
              return false;
            }),
        ),
      ),
      multerOpts: {
        limits: {
          fileSize: 8388608, // 8mb
        },
      },
      useSecurity: this.metadata.controllers.some(controller => controller.methods.some(method => !!method.security.length)),
    };
    return {
      ...context,
      models: this.buildRequestModels(context.controllers.flatMap(controller => controller.actions.flatMap(action => Object.values(action.parameters)))),
      routes: context.controllers
        .flatMap(controller => controller.actions.map(action => ({ ...action, controllerName: controller.name })))
        .sort(
          (left, right) =>
            compareRoutePaths(left.fullPath, right.fullPath) || (left.method === 'head' ? 0 : left.method === 'get' ? 1 : 2) - (right.method === 'head' ? 0 : right.method === 'get' ? 1 : 2),
        ),
    };
  }

  protected getRelativeImportPath(fileLocation: string) {
    const currentExt = path.extname(fileLocation);
    let newExtension = this.options.rewriteRelativeImportExtensions ? currentExt : '';

    if (!this.options.rewriteRelativeImportExtensions) {
      switch (currentExt) {
        case '.ts':
        default:
          newExtension = '.js';
          break;
        case '.mts':
          newExtension = '.mjs';
          break;
        case '.cts':
          throw new Error(`CommonJS controller files are not supported: ${fileLocation}`);
      }
    }

    fileLocation = fileLocation.replace(/\.(ts|mts|cts)$/, ''); // no ts extension in import
    return `./${path.relative(this.options.routesDir, fileLocation).replace(/\\/g, '/')}${newExtension}`;
  }

  protected buildPropertySchema(source: Tsoa.Property): TsoaRoute.PropertySchema {
    const propertySchema = this.buildProperty(source.type);
    propertySchema.default = source.default;
    propertySchema.required = source.required ? true : undefined;

    if (Object.keys(source.validators).length > 0) {
      propertySchema.validators = source.validators;
    }
    return propertySchema;
  }

  protected buildParameterSchema(source: Tsoa.Parameter): TsoaRoute.ParameterSchema {
    const property = this.buildProperty(source.type);
    const parameter = {
      default: source.default,
      in: source.in,
      name: source.name,
      required: source.required ? true : undefined,
    } as TsoaRoute.ParameterSchema;
    const parameterSchema = Object.assign(parameter, property);

    if (Object.keys(source.validators).length > 0) {
      parameterSchema.validators = source.validators;
    }

    return parameterSchema;
  }

  protected buildProperty(type: Tsoa.Type): TsoaRoute.PropertySchema {
    const schema: TsoaRoute.PropertySchema = {
      dataType: type.dataType,
    };

    if (isRefType(type)) {
      schema.dataType = undefined;
      schema.ref = type.refName;
    }

    if (type.dataType === 'array') {
      const arrayType = type;

      if (isRefType(arrayType.elementType)) {
        schema.array = {
          dataType: arrayType.elementType.dataType,
          ref: arrayType.elementType.refName,
        };
      } else {
        schema.array = this.buildProperty(arrayType.elementType);
      }
    }

    if (type.dataType === 'enum') {
      schema.enums = type.enums;
    }

    if (type.dataType === 'tuple') {
      schema.tuple = {
        items: type.types.map(item => this.buildProperty(item)),
        ...(type.minItems !== undefined && { minItems: type.minItems }),
        ...(type.restType && { rest: this.buildProperty(type.restType) }),
      };
    }

    if (type.dataType === 'union' || type.dataType === 'intersection') {
      schema.subSchemas = type.types.map(type => this.buildProperty(type));
    }

    if (type.dataType === 'nestedObjectLiteral') {
      const objLiteral = type;

      schema.nestedProperties = objLiteral.properties.reduce((acc, prop) => {
        return { ...acc, [prop.name]: this.buildPropertySchema(prop) };
      }, {});

      schema.additionalProperties = objLiteral.additionalProperties && this.buildProperty(objLiteral.additionalProperties);
    }

    return schema;
  }

  protected async shouldWriteFile(fileName: string, content: string) {
    if (this.options.noWriteIfUnchanged !== false) {
      if (await fsExists(fileName)) {
        const existingContent = (await fsReadFile(fileName)).toString();
        return content !== existingContent;
      }
    }
    return true;
  }
}
