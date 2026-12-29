import { Controller, ExpressTemplateService } from '@iffa/tsoa-runtime';
import { expect } from 'chai';
import express from 'express';
import 'mocha';
import { once } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { setTimeout } from 'node:timers/promises';
import request from 'supertest';

describe('ExpressTemplateService response serialization', () => {
  const templateService = new ExpressTemplateService({}, { noImplicitAdditionalProperties: 'throw-on-extras', bodyCoercion: true });

  class ReturningController extends Controller {
    constructor(
      private readonly data: unknown,
      headers: Record<string, string>,
    ) {
      super();
      Object.entries(headers).forEach(([name, value]) => this.setHeader(name, value));
    }

    public async handle() {
      return this.data;
    }
  }

  function serve(data: unknown, headers: Record<string, string> = {}) {
    const app = express();
    app.get('/', (_req, res, next) => {
      void templateService.apiHandler({ methodName: 'handle', controller: new ReturningController(data, headers), response: res, next, validatedArgs: [], successStatus: undefined });
    });
    return request(app as Parameters<typeof request>[0])
      .get('/')
      .buffer(true);
  }

  it('sends a string as JSON when the controller set no content type', async () => {
    const res = await serve('<script>alert(1)</script>');

    expect(res.type).to.equal('application/json');
    expect(res.text).to.equal('"<script>alert(1)</script>"');
  });

  it('sends a string as-is when the controller set a non-JSON content type', async () => {
    const res = await serve('a,b', { 'Content-Type': 'text/csv' });

    expect(res.type).to.equal('text/csv');
    expect(res.text).to.equal('a,b');
  });

  it('quotes a string when the controller set a JSON content type', async () => {
    const res = await serve('a', { 'Content-Type': 'application/json' });

    expect(res.text).to.equal('"a"');
  });

  it('sends a number as JSON', async () => {
    const res = await serve(404);

    expect(res.status).to.equal(200);
    expect(res.body).to.equal(404);
  });

  it('sends a Buffer as binary', async () => {
    const res = await serve(Buffer.from('bytes'));

    expect(res.type).to.equal('application/octet-stream');
    expect(Buffer.from(res.body).toString()).to.equal('bytes');
  });

  it('sends a Uint8Array view as binary, keeping its offset and length', async () => {
    const res = await serve(new Uint8Array(Buffer.from('xxbytesxx')).subarray(2, 7));

    expect(res.type).to.equal('application/octet-stream');
    expect(Buffer.from(res.body).toString()).to.equal('bytes');
  });

  it('answers 204 for undefined, and for null without a JSON content type', async () => {
    expect((await serve(undefined)).status).to.equal(204);
    expect((await serve(null)).status).to.equal(204);
  });

  it('aborts the connection on a stream error after data was sent', async () => {
    let started = false;
    const stream = new Readable({
      read() {
        if (!started) {
          started = true;
          this.push('partial');
          void setTimeout(20).then(() => this.destroy(new Error('stream_test_error')));
        }
      },
    });

    const error = await serve(stream).then(
      () => undefined,
      (failure: NodeJS.ErrnoException) => failure,
    );

    expect(error?.code).to.equal('ECONNRESET');
  });

  it('sends null as JSON when the controller set a JSON content type', async () => {
    const res = await serve(null, { 'Content-Type': 'application/json' });

    expect(res.status).to.equal(200);
    expect(res.text).to.equal('null');
  });
});

describe('ExpressTemplateService stream errors before any data', () => {
  const templateService = new ExpressTemplateService({}, { noImplicitAdditionalProperties: 'throw-on-extras', bodyCoercion: true });

  class FailingDownloadController extends Controller {
    constructor() {
      super();
      this.setHeader('Content-Type', 'application/pdf');
      this.setHeader('Content-Disposition', 'attachment; filename="report.pdf"');
      this.setStatus(206);
    }

    public async download() {
      return new Readable({
        read() {
          this.destroy(new Error('stream_test_error'));
        },
      });
    }
  }

  function serve(errorHandler: express.ErrorRequestHandler, earlierMiddleware: express.RequestHandler = (_req, _res, next) => next()) {
    const app = express();
    app.get('/', earlierMiddleware, (_req, res, next) => {
      void templateService.apiHandler({ methodName: 'download', controller: new FailingDownloadController(), response: res, next, validatedArgs: [] });
    });
    app.use(errorHandler);
    return request(app as Parameters<typeof request>[0]).get('/');
  }

  it('hands the error handler a response without the controller status and headers', async () => {
    const res = await serve((error: Error, _req, res, _next) => {
      res.json({ message: error.message });
    });

    expect(res.status).to.equal(200);
    expect(res.type).to.equal('application/json');
    expect(res.headers).to.not.have.property('content-disposition');
    expect(res.body).to.deep.equal({ message: 'stream_test_error' });
  });

  it('keeps headers set by earlier middleware', async () => {
    const res = await serve(
      (error: Error, _req, res, _next) => {
        res.status(500).json({ message: error.message });
      },
      (_req, res, next) => {
        res.setHeader('X-Request-Id', 'abc');
        res.setHeader('Content-Disposition', 'inline');
        next();
      },
    );

    expect(res.status).to.equal(500);
    expect(res.headers['x-request-id']).to.equal('abc');
    expect(res.headers['content-disposition']).to.equal('inline');
  });
});

describe('ExpressTemplateService abandoned responses and streams', () => {
  const templateService = new ExpressTemplateService({}, { noImplicitAdditionalProperties: 'throw-on-extras', bodyCoercion: true });
  const args = JSON.stringify({ respond: { in: 'res', name: 'respond', required: true }, req: { in: 'request', name: 'req', required: true } });

  type Respond = (status: number, data: unknown, headers?: Record<string, string>) => void;
  const csv = { 'Content-Type': 'text/csv' };

  function serve(handle: (respond: Respond, req: express.Request) => unknown) {
    class TestController extends Controller {
      public handle(respond: Respond, req: express.Request) {
        return handle(respond, req);
      }
    }
    const app = express();
    app.get('/', templateService.createHandler(TestController, 'handle', undefined, args));
    app.use(((error: Error, _req, res, _next) => {
      res.status(500).json({ message: error.message });
    }) as express.ErrorRequestHandler);
    return request(app as Parameters<typeof request>[0])
      .get('/')
      .timeout(1000);
  }

  // The first chunk arrives after the controller's return value has been handled.
  const delayedStream = () =>
    Readable.from(
      (async function* () {
        await setTimeout(10);
        yield 'a';
        yield 'b';
      })(),
    );

  it('destroys a returned stream when the response was already answered', async () => {
    const stream = delayedStream();
    const res = await serve((_respond, req) => {
      req.res!.status(503).end();
      return stream;
    });

    expect(res.status).to.equal(503);
    await setTimeout(10);
    expect(stream.destroyed).to.equal(true);
  });

  it('sends a stream passed to the responder when the controller returns nothing', async () => {
    const res = await serve(respond => respond(201, delayedStream(), csv));

    expect(res.status).to.equal(201);
    expect(res.text).to.equal('ab');
  });

  it('sends a stream once when it is both passed to the responder and returned', async () => {
    const res = await serve(respond => {
      const stream = delayedStream();
      respond(200, stream, csv);
      return stream;
    });

    expect(res.text).to.equal('ab');
  });

  it('hands a stream that closes before any data to the error handler', async () => {
    const res = await serve(
      () =>
        new Readable({
          read() {
            this.destroy();
          },
        }),
    );

    expect(res.status).to.equal(500);
    expect(res.body).to.deep.equal({ message: 'Premature close' });
  });

  it('aborts the connection when a stream closes partway', async () => {
    const stream = new PassThrough();
    stream.write('partial');
    const error = await serve(() => {
      void setTimeout(20).then(() => stream.destroy());
      return stream;
    }).then(
      () => undefined,
      (failure: NodeJS.ErrnoException) => failure,
    );

    expect(error?.code).to.equal('ECONNRESET');
  });

  it('hands the error of a stream that failed before it was returned to the error handler', async () => {
    const stream = new PassThrough();
    stream.on('error', () => {});
    stream.destroy(new Error('stream_test_error'));
    await setTimeout(1);

    const res = await serve(() => stream);

    expect(res.status).to.equal(500);
    expect(res.body).to.deep.equal({ message: 'stream_test_error' });
  });

  it('answers with an empty body for a stream that already ended', async () => {
    const stream = Readable.from([]);
    stream.resume();
    await once(stream, 'close');

    const res = await serve(() => stream);

    expect(res.status).to.equal(200);
    expect(res.headers['content-length']).to.equal('0');
  });

  it('does not serialise a result for a client that has disconnected', async () => {
    let serialised = false;
    let handled: Promise<unknown> | undefined;
    await serve((_respond, req) => {
      const closed = once(req.res!, 'close');
      req.socket.destroy();
      const result = closed.then(() => ({
        toJSON() {
          serialised = true;
        },
      }));
      handled = result;
      return result;
    }).catch(() => undefined);
    await handled;
    await setTimeout(1);

    expect(serialised).to.equal(false);
  });
});
