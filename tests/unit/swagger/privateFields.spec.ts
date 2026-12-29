import { MetadataGenerator } from '@iffa/tsoa-cli/metadataGeneration/metadataGenerator';
import { SpecGenerator3 } from '@iffa/tsoa-cli/swagger/specGenerator3';
import { expect } from 'chai';
import 'mocha';
import { getDefaultExtendedOptions } from '../../fixtures/defaultOptions';

describe('Classes with #private fields', () => {
  it('describes only the public properties, also of a base class and a mapped type', () => {
    const metadata = new MetadataGenerator('./fixtures/controllers/privateFieldsController.ts').Generate();
    const schemas = new SpecGenerator3(metadata, getDefaultExtendedOptions()).GetSpec().components.schemas!;
    expect(schemas.AdminAccount.properties).to.have.all.keys('name', 'role');
    expect(schemas.Partial_AdminAccount_.properties).to.have.all.keys('name', 'role');
  });
});
