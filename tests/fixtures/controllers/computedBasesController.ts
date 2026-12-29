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

declare const symbolKey: unique symbol;
declare const SymbolKeyed: new () => { [symbolKey]: string; key: string };

const Named = timestamped(Plain);
// Same name as the constant, but a class extends the value.
interface Named {
  unrelated: string;
}

const Nullable = class {
  value!: string | null;
};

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
export class ExtendsNamedConstant extends Named {
  own!: string;
}
export class ExtendsSymbolKeyed extends SymbolKeyed {
  own!: string;
}
export class ExtendsNullable extends Nullable {
  own!: string;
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

  @Get('Named')
  public async named(): Promise<ExtendsNamedConstant> {
    return new ExtendsNamedConstant();
  }

  @Get('SymbolKeyed')
  public async symbolKeyed(): Promise<ExtendsSymbolKeyed> {
    return new ExtendsSymbolKeyed();
  }

  @Get('Nullable')
  public async nullable(): Promise<ExtendsNullable> {
    return new ExtendsNullable();
  }
}
