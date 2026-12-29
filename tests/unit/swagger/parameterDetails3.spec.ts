import { expect } from 'chai';
import 'mocha';
import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { SpecGenerator3 } from '@iffa/tsoa-cli/swagger/specGenerator3';
import { SpecGenerator31 } from '@iffa/tsoa-cli/swagger/specGenerator31';
import { Swagger } from '@iffa/tsoa-runtime';
import { getDefaultOptions } from '../../fixtures/defaultOptions';
import { ExtendedSpecConfig } from '@iffa/tsoa-cli/cli';

describe('Parameter generation for OpenAPI 3.0.0', () => {
  const metadata = new MetadataGenerator('./fixtures/controllers/parameterController.ts').Generate();

  const defaultConfig = getDefaultOptions();
  const defaultOptions: ExtendedSpecConfig = { ...defaultConfig.spec, noImplicitAdditionalProperties: 'ignore', entryFile: defaultConfig.entryFile };
  const optionsWithNoAdditional = Object.assign<object, ExtendedSpecConfig, Partial<ExtendedSpecConfig>>({}, defaultOptions, {
    noImplicitAdditionalProperties: 'silently-remove-extras',
  });

  interface SpecAndName {
    spec: Swagger.Spec3;
    /**
     * If you want to add another spec here go for it. The reason why we use a string literal is so that tests below won't have "magic string" errors when expected test results differ based on the name of the spec you're testing.
     */
    specName: 'specDefault' | 'specWithNoImplicitExtras';
  }

  const specDefault: SpecAndName = {
    spec: new SpecGenerator3(metadata, defaultOptions).GetSpec(),
    specName: 'specDefault',
  };
  const specWithNoImplicitExtras: SpecAndName = {
    spec: new SpecGenerator3(metadata, optionsWithNoAdditional).GetSpec(),
    specName: 'specWithNoImplicitExtras',
  };

  /**
   * This allows us to iterate over specs that have different options to ensure that certain behavior is consistent
   */
  const allSpecs: SpecAndName[] = [specDefault, specWithNoImplicitExtras];

  function forSpec(chosenSpec: SpecAndName): string {
    return `for the ${chosenSpec.specName} spec`;
  }

  allSpecs.forEach(currentSpec => {
    describe(`for ${currentSpec.specName}`, () => {
      it('should generate a body parameter', () => {
        const bodySpec = currentSpec.spec.paths['/ParameterTest/Bodies'].post!.requestBody!.content['application/json'].schema;

        expect(bodySpec).to.deep.eq(
          {
            items: {
              $ref: '#/components/schemas/ParameterTestModel',
            },
            type: 'array',
            description: 'Body description',
          },
          `for spec ${forSpec(currentSpec)}`,
        );
      });
    });
  });

  [
    { version: '3.0', spec: specDefault.spec, nullableString: { type: 'string', nullable: true } },
    { version: '3.1', spec: new SpecGenerator31(metadata, { ...defaultOptions, specVersion: 3.1 }).GetSpec(), nullableString: { type: ['string', 'null'] } },
  ].forEach(({ version, spec, nullableString }) => {
    describe(`JSDoc on @Queries() properties in OpenAPI ${version}`, () => {
      const parameter = (name: string) => {
        const found = spec.paths['/ParameterTest/JsDocQueries'].get!.parameters!.find(candidate => candidate.name === name);
        if (!found) {
          throw new Error(`Query parameter ${name} not defined!`);
        }
        return found as Swagger.Parameter3;
      };

      it('writes @format to the schema, over the format of the type', () => {
        expect(parameter('endsAfter').schema).to.deep.include({ type: 'string', format: 'date-time' });
        expect(parameter('nullableEndsAfter').schema).to.deep.include({ ...nullableString, format: 'date-time' });
        expect(parameter('ratio').schema).to.deep.include({ type: 'number', format: 'float' });
        expect(parameter('plainNumber').schema).to.deep.include({ type: 'number', format: 'double' });
      });

      it('keeps a $ref schema a plain reference', () => {
        expect(parameter('gender').schema).to.deep.equal({ $ref: '#/components/schemas/Gender' });
      });

      it('writes @title to the schema and @extension to the parameter', () => {
        expect(parameter('titled').schema).to.deep.include({ type: 'string', title: 'Title text' });
        expect(parameter('titled')).to.have.property('x-key-1', 'value-1');
        expect(parameter('titledUnion').schema).to.have.property('title', 'Title text');
        expect(parameter('titledUnion').schema.anyOf).to.deep.include.members([{ type: 'string' }, { type: 'number', format: 'double' }]);
        expect(parameter('titledGender').schema).to.deep.equal({ $ref: '#/components/schemas/Gender' });
        expect(parameter('titledGender')).to.have.property('x-key-1', 'value-1');
      });

      it('reads the description and tags from the last of two stacked JSDoc blocks', () => {
        expect(parameter('stacked').description).to.equal('New text');
        expect(parameter('stacked').schema.maxLength).to.equal(20);
      });

      it('leaves the text of a block tag out of the description', () => {
        expect(parameter('remarked').description).to.equal('Public text');
        expect(parameter('remarked').schema.format).to.equal('password');
      });
    });
  });
});
