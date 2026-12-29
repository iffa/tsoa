import { Request as ExRequest, Response as ExResponse, NextFunction as ExNext, RequestHandler } from 'express';

import { Controller } from '../../../interfaces/controller';
import { FieldErrors } from '../../templateHelpers';
import { TsoaRoute } from '../../tsoa-route';
import { ValidateError } from '../../templateHelpers';
import { TemplateService } from '../templateService';
import { Readable, finished } from 'node:stream';

type ExpressApiHandlerParameters = {
  methodName: string;
  controller: Controller | object;
  response: ExResponse;
  next: ExNext;
  validatedArgs: any[];
  successStatus?: number;
};

type ExpressValidationArgsParameters = {
  args: Record<string, TsoaRoute.ParameterSchema>;
  request: ExRequest;
  response: ExResponse;
};

type ExpressReturnHandlerParameters = {
  response: ExResponse;
  headers: any;
  statusCode?: number;
  data?: any;
  next?: ExNext;
};

export class ExpressTemplateService extends TemplateService<ExpressApiHandlerParameters, ExpressValidationArgsParameters, ExpressReturnHandlerParameters> {
  /**
   * A generated route parses its `args` object once and hands back that same object on
   * every request, so the parameter list derived from it is stable and worth caching. A caller that builds a fresh object per request simply never hits.
   */
  private static readonly parameterLists = new WeakMap<object, TsoaRoute.ParameterSchema[]>();

  /** Responses a stream was piped to. `headersSent` stays false until its first chunk. */
  private static readonly streaming = new WeakSet<ExResponse>();

  private getParameters(args: Record<string, TsoaRoute.ParameterSchema>): TsoaRoute.ParameterSchema[] {
    let parameters = ExpressTemplateService.parameterLists.get(args);

    if (!parameters) {
      parameters = Object.values(args);
      ExpressTemplateService.parameterLists.set(args, parameters);
    }

    return parameters;
  }

  /**
   * The handler of one generated route. `argsJson` holds the schema of each parameter and is
   * parsed on the route's first request.
   */
  createHandler(controllerClass: new () => Controller | object, methodName: string, successStatus: number | undefined, argsJson: string): RequestHandler {
    let args: Record<string, TsoaRoute.ParameterSchema> | undefined;

    const handler: RequestHandler = async (request, response, next) => {
      try {
        args ??= JSON.parse(argsJson) as Record<string, TsoaRoute.ParameterSchema>;
        const validatedArgs = this.getValidatedArgs({ args, request, response });
        const controller = new controllerClass();
        await this.apiHandler({ methodName, controller, response, next, validatedArgs, successStatus });
      } catch (err) {
        return next(err);
      }
    };

    // Express and tracing tools label a route's handler by its function name.
    return Object.defineProperty(handler, 'name', { value: `${controllerClass.name}_${methodName}` });
  }

  async apiHandler(params: ExpressApiHandlerParameters) {
    const { methodName, controller, response, validatedArgs, successStatus, next } = params;

    try {
      const data = await this.buildPromise(methodName, controller, validatedArgs);
      let statusCode = successStatus;
      let headers;
      if (this.isController(controller)) {
        headers = controller.getHeaders();
        statusCode = controller.getStatus() || statusCode;
      }

      this.returnHandler({ response, headers, statusCode, data, next });
    } catch (error) {
      return next(error);
    }
  }

  getValidatedArgs(params: ExpressValidationArgsParameters): any[] {
    const { args, request, response } = params;

    this.validationService.reset();
    const fieldErrors: FieldErrors = {};
    const readQueryValue = this.createQueryReader(request);
    const values = this.getParameters(args).map(param => {
      const name = param.name;
      switch (param.in) {
        case 'request':
          return request;
        case 'request-prop': {
          const descriptor = Object.getOwnPropertyDescriptor(request, name);
          const value = descriptor ? descriptor.value : undefined;
          return this.validationService.ValidateParam(param, value, name, fieldErrors, false, undefined);
        }
        case 'query':
          return this.validationService.ValidateParam(param, readQueryValue(name), name, fieldErrors, false, undefined);
        case 'queries':
          return this.validationService.ValidateParam(param, request.query, name, fieldErrors, false, undefined);
        case 'path':
          return this.validationService.ValidateParam(param, request.params[name], name, fieldErrors, false, undefined);
        case 'header':
          return this.validationService.ValidateParam(param, request.header(name), name, fieldErrors, false, undefined);
        case 'body': {
          if (param.dataType === 'binary') {
            if (!request.readableEnded) {
              return request;
            }
            fieldErrors[name] = { message: 'request body was already consumed by a body parser' };
            return;
          }
          const bodyFieldErrors: FieldErrors = {};
          const bodyArgs = this.validationService.ValidateParam(param, this.normalizeRequestBody(request), name, bodyFieldErrors, true, undefined);
          Object.keys(bodyFieldErrors).forEach(key => {
            fieldErrors[key] = { message: bodyFieldErrors[key].message };
          });
          return bodyArgs;
        }
        case 'body-prop': {
          const bodyPropFieldErrors: FieldErrors = {};
          const bodyPropArgs = this.validationService.ValidateParam(param, request.body?.[name], name, bodyPropFieldErrors, true, 'body.');
          Object.keys(bodyPropFieldErrors).forEach(key => {
            fieldErrors[key] = { message: bodyPropFieldErrors[key].message };
          });
          return bodyPropArgs;
        }
        case 'formData': {
          const files = this.getParameters(args).filter(p => p.dataType === 'file' || (p.dataType === 'array' && p.array && p.array.dataType === 'file'));
          if ((param.dataType === 'file' || (param.dataType === 'array' && param.array && param.array.dataType === 'file')) && files.length > 0) {
            // multer sets request.files. The runtime doesn't depend on multer's types.
            const requestFiles = (request as ExRequest & { files?: Record<string, unknown[]> }).files;

            const fileArgs = this.validationService.ValidateParam(param, requestFiles?.[name], name, fieldErrors, false, undefined);
            if (param.dataType === 'array') {
              return fileArgs;
            }
            return Array.isArray(fileArgs) && fileArgs.length === 1 ? fileArgs[0] : fileArgs;
          }
          return this.validationService.ValidateParam(param, request.body?.[name], name, fieldErrors, false, undefined);
        }
        case 'res':
          return (status: number | undefined, data: any, headers: any) => {
            // request.next is express's own handle on the middleware chain; getValidatedArgs
            // is not handed one.
            this.returnHandler({ response, headers, statusCode: status, data, next: request.next });
          };
      }
    });

    if (Object.keys(fieldErrors).length > 0) {
      throw new ValidateError(fieldErrors, '');
    }
    return values;
  }

  /**
   * Express parses the query string on every read of `request.query`, so query parameters share one
   * read. Validation changes nested values in place, so a name that was already handed out is read
   * again. `@Queries()` changes the object itself and reads its own.
   */
  private createQueryReader(request: ExRequest): (name: string) => unknown {
    const usedNames = new Set<string>();
    let query: ExRequest['query'] | undefined;

    return name => {
      if (query === undefined || usedNames.has(name)) {
        query = request.query;
        usedNames.clear();
      }
      usedNames.add(name);
      return query[name];
    };
  }

  /**
   * body-parser represents an absent request body as an empty object, so an optional
   * `@Body()` would be validated against `{}` and fail on its required properties. An empty
   * plain object reads as absent only when the request carried no payload - a client that
   * sends `{}` did send a body. Only a plain object counts - an empty array or buffer body
   * is a body.
   */
  private normalizeRequestBody(request: ExRequest): unknown {
    const body = request.body;

    if (typeof body !== 'object' || body === null) {
      return body;
    }

    const prototype = Object.getPrototypeOf(body);
    const isPlainObject = prototype === Object.prototype || prototype === null;

    if (!isPlainObject || Object.keys(body).length > 0) {
      return body;
    }

    return this.hasPayload(request) ? body : undefined;
  }

  private hasPayload(request: ExRequest): boolean {
    if (request.headers['transfer-encoding'] !== undefined) {
      return true;
    }

    const contentLength = request.headers['content-length'];

    return contentLength !== undefined && contentLength !== '0';
  }

  protected returnHandler(params: ExpressReturnHandlerParameters) {
    const { response, statusCode, data, next } = params;
    let { headers } = params;
    headers = headers || {};

    const stream: Readable | undefined = typeof data?.pipe === 'function' && typeof data._read === 'function' ? data : undefined;

    if (response.headersSent || ExpressTemplateService.streaming.has(response)) {
      if (stream) {
        this.discardStream(stream, response);
      }
      return;
    }
    if (response.destroyed && !stream) {
      return;
    }
    const restoreResponse = this.captureResponseState(response, Object.keys(headers));
    Object.keys(headers).forEach((name: string) => {
      response.set(name, headers[name]);
    });

    const contentType = response.get('Content-Type');
    const isJsonResponse = contentType?.includes('json') ?? false;

    if (stream) {
      response.status(statusCode || 200);
      this.pipeStream(stream, response, restoreResponse, next);
    } else if (data === undefined || (data === null && !isJsonResponse)) {
      response.status(statusCode || 204).end();
    } else if (data instanceof Uint8Array) {
      // send() only recognises Buffer as binary and would JSON-encode any other Uint8Array
      response.status(statusCode || 200).send(Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    } else if (typeof data === 'string' && contentType !== undefined && !isJsonResponse) {
      response.status(statusCode || 200).send(data);
    } else {
      // The spec documents these as application/json. send() would emit a bare string as text/html.
      response.status(statusCode || 200).json(data);
    }
  }

  /**
   * Returns a function that puts the status and the given headers back to what earlier
   * middleware left. An error handler then answers without the success status, content type
   * or disposition that the controller set for its stream.
   */
  private captureResponseState(response: ExResponse, headerNames: string[]): () => void {
    const statusCode = response.statusCode;
    const headers = headerNames.map(name => [name, response.getHeader(name)] as const);
    return () => {
      response.statusCode = statusCode;
      headers.forEach(([name, value]) => (value === undefined ? response.removeHeader(name) : response.setHeader(name, value)));
    };
  }

  /**
   * Destroys a stream that will never be sent, once the response is done. A stream that is
   * already flowing has another consumer, such as an earlier responder call, and is left alone.
   */
  private discardStream(stream: Readable, response: ExResponse) {
    if (stream.readableFlowing !== null) {
      return;
    }
    stream.on('error', () => {});
    finished(response, () => stream.destroy());
  }

  /**
   * stream.pipeline destroys the response as soon as the source fails, which leaves the error
   * handler nothing to answer with. An error before any data goes to next; after that the
   * response is destroyed, so the client sees a truncated transfer.
   */
  private pipeStream(stream: Readable, response: ExResponse, restoreResponse: () => void, next?: ExNext) {
    const { streaming } = ExpressTemplateService;
    const fail = (error: Error) => {
      streaming.delete(response);
      stream.unpipe(response);
      if (!response.headersSent && next) {
        restoreResponse();
        next(error);
        return;
      }
      response.destroy();
    };

    streaming.add(response);
    stream.on('error', fail);
    // Covers a stream that closes without an 'error' event, or failed before it got here. Some
    // older streams emit 'close' while they still have data to send; those are not destroyed.
    finished(stream, { writable: false }, error => {
      if (error && stream.destroyed && !response.destroyed && streaming.has(response)) {
        fail(error);
      }
    });
    finished(response, () => stream.destroy());
    stream.pipe(response);
  }
}
