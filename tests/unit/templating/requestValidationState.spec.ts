import { ExpressTemplateService, TsoaRoute } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import 'mocha';

it('starts every request with a clean state', () => {
  const models: TsoaRoute.Models = {
    Json: { dataType: 'refAlias', type: { dataType: 'union', subSchemas: [{ dataType: 'string' }, { dataType: 'array', array: { ref: 'Json' } }] } },
  };
  const service = new ExpressTemplateService(models, { bodyCoercion: false, noImplicitAdditionalProperties: 'silently-remove-extras' });
  const args: Record<string, TsoaRoute.ParameterSchema> = { value: { in: 'body', name: 'value', required: true, ref: 'Json' } };
  const validate = () => service.getValidatedArgs({ args, request: { body: 'a' } as never, response: {} as never });

  const guard = service['validationService']['refRecursionGuard'] as { leave: () => void };
  guard.leave = () => {
    throw new Error('interrupted');
  };
  expect(validate).to.throw('interrupted');
  Reflect.deleteProperty(guard, 'leave');

  expect(validate()).to.deep.equal(['a']);
});
