import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { SpecGenerator3 } from '@iffa/tsoa-cli/swagger/specGenerator3';
import { SpecGenerator31 } from '@iffa/tsoa-cli/swagger/specGenerator31';
import { expect } from 'chai';
import { getDefaultExtendedOptions } from '../../fixtures/defaultOptions';

const metadata = new MetadataGenerator('./fixtures/controllers/specDetailsController.ts', { strict: true }).Generate();

for (const [version, Generator] of [
  ['3.0', SpecGenerator3],
  ['3.1', SpecGenerator31],
] as const) {
  describe(`Schema and parameter details in OpenAPI ${version}`, () => {
    const spec = new Generator(metadata, getDefaultExtendedOptions()).GetSpec();
    const schemas = spec.components.schemas!;

    it('writes the extensions of a model to its schema', () => {
      expect(schemas.ExtendedInterface).to.include({ 'x-model': 'interface', 'x-merged': true });
      expect(schemas.ExtendedClass).to.include({ 'x-model': 'class' });
      expect(schemas.ExtendedAlias).to.include({ 'x-model': 'alias' });
      expect(schemas.ExtendedEnum).to.include({ 'x-model': 'enum' });
    });

    it('keeps the title of a mapped property that refers to a model', () => {
      expect(schemas.Partial_TitledModel_.properties!.value.title).to.equal('Property title');
    });

    it('leaves out models that only hidden methods and parameters use', () => {
      expect(schemas).to.include.keys('SharedModel');
      expect(schemas).to.not.have.any.keys('HiddenModel', 'HiddenNestedModel', 'HiddenFlag');
    });

    it('reads every argument of a Date default', () => {
      const [parts, timestamp, ...rest] = spec.paths['/SpecDetails/Dates'].get!.parameters!;
      expect(parts.schema.default).to.equal(new Date(2018, 1, 15).toISOString());
      expect(timestamp.schema.default).to.equal('1970-01-01T00:00:01.000Z');
      expect(rest).to.deep.equal([]);
    });

    it('describes a NodeJS.ReadableStream like a Readable', () => {
      expect(spec.paths['/SpecDetails/NodeStream'].get!.responses['200'].content!['application/json'].schema).to.deep.equal({ type: 'string', format: 'byte' });
      expect(schemas).to.not.have.property('NodeJS.ReadableStream');
    });
  });
}
