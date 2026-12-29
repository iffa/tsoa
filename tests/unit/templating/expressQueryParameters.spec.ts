import { ExpressTemplateService, TsoaRoute } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import express from 'express';
import 'mocha';
import request from 'supertest';

describe('ExpressTemplateService query parameters', () => {
  const models: TsoaRoute.Models = {
    Named: { dataType: 'refObject', properties: { name: { dataType: 'string', required: true } }, additionalProperties: false },
    Sized: { dataType: 'refObject', properties: { size: { dataType: 'double', required: true } }, additionalProperties: false },
    NamedFilter: { dataType: 'refObject', properties: { filter: { ref: 'Named', required: true } }, additionalProperties: false },
  };
  const templateService = new ExpressTemplateService(models, { noImplicitAdditionalProperties: 'silently-remove-extras', bodyCoercion: true });

  async function validate(args: Record<string, TsoaRoute.ParameterSchema>, query: string, queryParser: unknown = 'extended') {
    const app = express();
    app.set('query parser', queryParser);
    app.get('/', (req, res) => {
      res.json(templateService.getValidatedArgs({ args, request: req, response: res }));
    });
    const res = await request(app as Parameters<typeof request>[0]).get(`/?${query}`);
    return res.body as unknown;
  }

  const named: TsoaRoute.ParameterSchema = { in: 'query', name: 'filter', ref: 'Named', required: true };
  const sized: TsoaRoute.ParameterSchema = { in: 'query', name: 'filter', ref: 'Sized', required: true };
  const queries: TsoaRoute.ParameterSchema = { in: 'queries', name: 'queries', ref: 'NamedFilter', required: true };
  const query = 'filter[name]=a&filter[size]=2';

  it('parses the query string once for several query parameters', async () => {
    let parses = 0;
    const parser = (text: string) => {
      parses++;
      return Object.fromEntries(new URLSearchParams(text));
    };
    const args: Record<string, TsoaRoute.ParameterSchema> = {
      a: { in: 'query', name: 'a', dataType: 'string', required: true },
      b: { in: 'query', name: 'b', dataType: 'double', required: true },
      c: { in: 'query', name: 'c', dataType: 'boolean', required: true },
    };

    expect(await validate(args, 'a=x&b=2&c=true', parser)).to.deep.equal(['x', 2, true]);
    expect(parses).to.equal(1);
  });

  it('validates each binding of a nested query value against the value that was sent', async () => {
    expect(await validate({ named, sized }, query)).to.deep.equal([{ name: 'a' }, { size: 2 }]);
  });

  it('keeps @Queries() from changing what a query parameter receives, in either order', async () => {
    expect(await validate({ queries, sized }, query)).to.deep.equal([{ filter: { name: 'a' } }, { size: 2 }]);
    expect(await validate({ sized, queries }, query)).to.deep.equal([{ size: 2 }, { filter: { name: 'a' } }]);
  });
});
