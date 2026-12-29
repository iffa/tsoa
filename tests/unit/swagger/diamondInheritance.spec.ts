import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { SpecGenerator3 } from '@iffa/tsoa-cli/swagger/specGenerator3';
import { Tsoa } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import { getDefaultExtendedOptions } from '../../fixtures/defaultOptions';

describe('Diamond inheritance', () => {
  const metadata = new MetadataGenerator('./fixtures/controllers/diamondInheritanceController.ts', { strict: true }).Generate();

  it('does not double the properties of a shared base with every layer', () => {
    const { properties } = metadata.referenceTypeMap.Layer10 as Tsoa.RefObjectType;
    expect(properties).to.have.lengthOf(2);
  });

  it('describes a property by the last parent that has it', () => {
    const { schemas } = new SpecGenerator3(metadata, getDefaultExtendedOptions()).GetSpec().components;
    expect(schemas!.Overridden.properties!.id.description).to.equal('From the base.');
  });
});
