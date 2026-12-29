import { expect } from 'chai';
import 'mocha';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { lazyModels, Tsoa } from '@iffa/tsoa-runtime';
import { DefaultRouteGenerator } from '@iffa/tsoa-cli/routeGeneration/defaultRouteGenerator';

const ref = (refName: string): Tsoa.RefObjectType => ({ dataType: 'refObject', refName, properties: [], deprecated: false });

const property = (name: string, type: Tsoa.Type): Tsoa.Property => ({ name, type, required: true, validators: {}, deprecated: false });

const controllerWithBody = (type: Tsoa.Type): Tsoa.Controller => ({
  location: 'controller.ts',
  name: 'Controller',
  path: '',
  methods: [
    {
      extensions: [],
      isHidden: false,
      method: 'post',
      name: 'create',
      parameters: [{ in: 'body', name: 'body', parameterName: 'body', type, required: true, validators: {}, deprecated: false }],
      path: '',
      type: ref('Response'),
      responses: [{ name: '200', description: 'Ok', schema: ref('Response') }],
      security: [],
    },
  ],
});

describe('RouteGenerator', () => {
  describe('.buildModels', () => {
    it('should produce models where additionalProperties are not allowed unless explicitly stated', () => {
      // Arrange
      const stringType: Tsoa.Type = {
        dataType: 'string',
      };
      const refThatShouldNotAllowExtras = 'refThatShouldNotAllowExtras';
      const refWithExtraStrings = 'refWithExtraStrings';
      const generator = new DefaultRouteGenerator(
        {
          controllers: [],
          referenceTypeMap: {
            [refThatShouldNotAllowExtras]: {
              dataType: 'refObject',
              properties: [
                {
                  name: 'aStringOnTheObject',
                  required: true,
                  type: stringType,
                  validators: {},
                  deprecated: false,
                },
              ],
              refName: refThatShouldNotAllowExtras,
              deprecated: false,
            },
            [refWithExtraStrings]: {
              additionalProperties: stringType,
              dataType: 'refObject',
              properties: [],
              refName: refThatShouldNotAllowExtras,
              deprecated: false,
            },
          },
        },
        {
          bodyCoercion: true,
          entryFile: 'mockEntryFile',
          routesDir: 'mockRoutesDir',
          noImplicitAdditionalProperties: 'silently-remove-extras',
        },
      );

      // Act
      const models = generator.buildModels();

      // Assert
      const strictModel = models[refThatShouldNotAllowExtras];
      if (!strictModel) {
        throw new Error(`.buildModels should have created a model for ${refThatShouldNotAllowExtras}`);
      }
      if (strictModel.dataType !== 'refObject') {
        throw new Error(`Expected strictModel.dataType to be refObject`);
      }
      expect(strictModel.additionalProperties).to.equal(false);
      const stringDictionaryModel = models[refWithExtraStrings];
      if (!stringDictionaryModel) {
        throw new Error(`.buildModels should have created a model for ${refWithExtraStrings}`);
      }
      if (stringDictionaryModel.dataType !== 'refObject') {
        throw new Error(`.buildModels should have created a model for ${refThatShouldNotAllowExtras}`);
      }
      expect(stringDictionaryModel.additionalProperties).to.deep.equal({
        dataType: stringType.dataType,
      });
    });
  });

  describe('.buildContent', () => {
    it('strips .ts from the end of module paths but not from the middle', () => {
      const generator = new DefaultRouteGenerator(
        {
          controllers: [
            {
              location: 'controllerWith.tsInPath.ts',
              methods: [],
              name: '',
              path: '',
            },
          ],
          referenceTypeMap: {},
        },
        {
          bodyCoercion: true,
          entryFile: 'mockEntryFile',
          routesDir: '.',
          noImplicitAdditionalProperties: 'silently-remove-extras',
        },
      );

      const models = generator.buildContent('{{#each controllers}}{{modulePath}}{{/each}}');

      expect(models).to.equal('./controllerWith.tsInPath.js');
    });

    it('adds js for routes if esm is true', () => {
      const generator = new DefaultRouteGenerator(
        {
          controllers: [
            {
              location: 'controller.ts',
              methods: [],
              name: '',
              path: '',
            },
          ],
          referenceTypeMap: {},
        },
        {
          bodyCoercion: true,
          entryFile: 'mockEntryFile',
          routesDir: '.',
          noImplicitAdditionalProperties: 'silently-remove-extras',
          esm: true,
        },
      );

      const models = generator.buildContent('{{#each controllers}}{{modulePath}}{{/each}}');

      expect(models).to.equal('./controller.js');
    });

    it('adds mjs for routes if esm is true and source is mts', () => {
      const generator = new DefaultRouteGenerator(
        {
          controllers: [
            {
              location: 'controller.mts',
              methods: [],
              name: '',
              path: '',
            },
          ],
          referenceTypeMap: {},
        },
        {
          bodyCoercion: true,
          entryFile: 'mockEntryFile',
          routesDir: '.',
          noImplicitAdditionalProperties: 'silently-remove-extras',
          esm: true,
        },
      );

      const models = generator.buildContent('{{#each controllers}}{{modulePath}}{{/each}}');

      expect(models).to.equal('./controller.mjs');
    });

    it('uses ts for routes if esm is true and rewriteRelativeImportExtensions is true', () => {
      const generator = new DefaultRouteGenerator(
        {
          controllers: [
            {
              location: 'controller.ts',
              methods: [],
              name: '',
              path: '',
            },
          ],
          referenceTypeMap: {},
        },
        {
          bodyCoercion: true,
          entryFile: 'mockEntryFile',
          routesDir: '.',
          noImplicitAdditionalProperties: 'silently-remove-extras',
          esm: true,
          rewriteRelativeImportExtensions: true,
        },
      );

      const models = generator.buildContent('{{#each controllers}}{{modulePath}}{{/each}}');

      expect(models).to.equal('./controller.ts');
    });

    it('uses mts for routes if rewriteRelativeImportExtensions and esm is true and source is mts', () => {
      const generator = new DefaultRouteGenerator(
        {
          controllers: [
            {
              location: 'controller.mts',
              methods: [],
              name: '',
              path: '',
            },
          ],
          referenceTypeMap: {},
        },
        {
          bodyCoercion: true,
          entryFile: 'mockEntryFile',
          routesDir: '.',
          noImplicitAdditionalProperties: 'silently-remove-extras',
          esm: true,
          rewriteRelativeImportExtensions: true,
        },
      );

      const models = generator.buildContent('{{#each controllers}}{{modulePath}}{{/each}}');

      expect(models).to.equal('./controller.mts');
    });

    it('keeps the models that parameters reach and leaves out the ones only responses use', () => {
      const string: Tsoa.Type = { dataType: 'string' };
      const alias = (refName: string, type: Tsoa.Type): Tsoa.RefAliasType => ({ dataType: 'refAlias', refName, type, validators: {}, deprecated: false });
      const referenceTypes: Tsoa.ReferenceType[] = [
        ref('Response'),
        { ...ref('Body'), properties: [property('first', ref('InProperty')), property('second', ref('Alias'))], additionalProperties: ref('InAdditionalProperties') },
        ref('InProperty'),
        ref('InAdditionalProperties'),
        alias('Alias', {
          dataType: 'union',
          types: [
            { dataType: 'array', elementType: ref('InArray') },
            { dataType: 'array', elementType: { dataType: 'array', elementType: ref('InNestedArray') } },
            { dataType: 'intersection', types: [ref('InIntersection'), string] },
            { dataType: 'nestedObjectLiteral', properties: [property('nested', ref('InLiteral'))], additionalProperties: ref('InLiteralAdditionalProperties') },
            { dataType: 'tuple', types: [ref('InTuple')], restType: ref('InTupleRest') },
            // Back to the start.
            ref('Body'),
          ],
        }),
        ref('InArray'),
        ref('InNestedArray'),
        ref('InIntersection'),
        ref('InLiteral'),
        ref('InLiteralAdditionalProperties'),
        ref('InTuple'),
        ref('InTupleRest'),
        { ...ref('OnlyInResponse'), properties: [property('body', ref('Body'))] },
      ];
      const generator = new DefaultRouteGenerator(
        {
          controllers: [controllerWithBody(ref('Body'))],
          referenceTypeMap: Object.fromEntries(referenceTypes.map(type => [type.refName, type])),
        },
        { bodyCoercion: true, entryFile: 'mockEntryFile', routesDir: '.', noImplicitAdditionalProperties: 'silently-remove-extras' },
      );

      const names = generator.buildContent('{{#each models}}{{@key}} {{/each}}').trim().split(' ');

      expect(names).to.deep.equal(referenceTypes.map(type => type.refName).filter(name => name !== 'Response' && name !== 'OnlyInResponse'));
    });

    it('writes models as ASCII strings that parse back to the same models', () => {
      const generator = new DefaultRouteGenerator(
        {
          controllers: [controllerWithBody({ dataType: 'union', types: [ref('Ääkköset'), ref('Plain')] })],
          referenceTypeMap: {
            Ääkköset: { dataType: 'refEnum', refName: 'Ääkköset', enums: ["it's 5 €", 'back\\slash', 'line\nbreak', '"quoted" 🎾'], deprecated: false },
            Plain: { dataType: 'refAlias', refName: 'Plain', type: { dataType: 'string' }, validators: { pattern: { value: "^\\d'+$" } }, deprecated: false },
          },
        },
        { bodyCoercion: true, entryFile: 'mockEntryFile', routesDir: '.', noImplicitAdditionalProperties: 'silently-remove-extras' },
      );

      const content = generator.buildContent('[{{#each models}}[{{{asciiJson @key}}}, {{{jsonString this}}}],{{/each}}]');
      const models = lazyModels(Object.fromEntries(runInNewContext(content) as Array<[string, string]>));

      expect(content).to.match(/^[\x20-\x7e]*$/);
      expect({ ...models }).to.deep.equal(JSON.parse(JSON.stringify(generator.buildModels())));
      expect(models.Plain).to.equal(models.Plain);
    });

    it('leaves the application untouched when there are no routes', () => {
      const generator = new DefaultRouteGenerator(
        { controllers: [], referenceTypeMap: {} },
        { bodyCoercion: true, entryFile: 'mockEntryFile', routesDir: '.', noImplicitAdditionalProperties: 'silently-remove-extras' },
      );
      const template = readFileSync(new URL('../../../packages/cli/src/routeGeneration/templates/express.hbs', import.meta.url), 'utf8');

      // Reading `app.router` creates it, and settings such as `strict routing` no longer apply after that.
      expect(generator.buildContent(template)).to.not.contain('indexRoutes(app)');
    });
  });
});
