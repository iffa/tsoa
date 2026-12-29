import { Controller, Get, Route } from '@iffa/tsoa-runtime';

declare const Untyped: any;

export class ExtendsUntyped extends Untyped {
  own!: string;
}

@Route('UntypedBase')
export class UntypedBaseController extends Controller {
  @Get()
  public async get(): Promise<ExtendsUntyped> {
    return new ExtendsUntyped();
  }
}
