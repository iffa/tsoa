import { Controller, Get, Route } from '@iffa/tsoa-runtime';

type Constructor = new (...args: any[]) => object;

export interface Address {
  city: string;
}

class Plain {
  base!: string;
  nested!: Address;
}

function timestamped<T extends Constructor>(Base: T) {
  class Timestamped extends Base {
    /**
     * When it was made
     * @minLength 10
     */
    createdAt!: string;
    note?: string;
    revision = 1;
    /** @ignore */
    ignored!: string;
    protected internal!: string;
    #secret = '';

    reveal() {
      return this.#secret;
    }
  }
  return Timestamped;
}

function boxed<T>() {
  return class {
    constructor(public value: T) {}
  };
}

const TimestampedPlain = timestamped(Plain);

export class ExtendsMixin extends timestamped(Plain) {
  own!: string;
}
export class ExtendsMixinConstant extends TimestampedPlain {
  own!: string;
}
export class ExtendsGenericMixin extends boxed<Address[]>() {
  own!: string;
}
export class ExtendsIndirectly extends ExtendsMixin {
  last!: string;
}

@Route('ComputedBases')
export class ComputedBasesController extends Controller {
  @Get('Mixin')
  public async mixin(): Promise<ExtendsMixin> {
    return new ExtendsMixin();
  }

  @Get('Constant')
  public async constant(): Promise<ExtendsMixinConstant> {
    return new ExtendsMixinConstant();
  }

  @Get('Generic')
  public async generic(): Promise<ExtendsGenericMixin> {
    return new ExtendsGenericMixin([]);
  }

  @Get('Indirect')
  public async indirect(): Promise<ExtendsIndirectly> {
    return new ExtendsIndirectly();
  }
}
