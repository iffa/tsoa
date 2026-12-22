import { TsoaRoute } from './tsoa-route';

/**
 * The models of a generated routes file, from the JSON of each one. A model is parsed when
 * a request first reads it and is a plain property from then on.
 */
export function lazyModels(json: Record<string, string>): TsoaRoute.Models {
  const models: TsoaRoute.Models = {};
  for (const name of Object.keys(json)) {
    Object.defineProperty(models, name, {
      configurable: true,
      enumerable: true,
      get() {
        const value = JSON.parse(json[name]) as TsoaRoute.ModelSchema;
        Object.defineProperty(models, name, { value });
        return value;
      },
    });
  }
  return models;
}
