import { Controller, Get, Route } from '@iffa/tsoa-runtime';

export interface Item {
  id: string;
  count: number;
}

export interface Base<T> {
  base: T;
}
export interface RenamedBase<Value> {
  base: Value;
}
export interface SameName<T> extends Base<T[]> {
  own: T;
}
export interface OtherName<T> extends RenamedBase<T[]> {
  own: T;
}
export interface Forwarded<T> extends RenamedBase<T> {
  own: T;
}

export interface Top<T> {
  top: T;
}
export interface Middle<T> extends Top<T[]> {
  middle: T;
}
export interface Bottom<T> extends Middle<T[]> {
  bottom: T;
}

export interface Pair<A, B> {
  first: A;
  second: B;
}
export interface Swapped<A, B> extends Pair<B, A> {
  own: A;
}

export class BaseClass<T> {
  base!: T;
}
export class DerivedClass<T> extends BaseClass<T[]> {
  own!: T;
}

export type BaseAlias<T> = { base: T };
export type ForwardingAlias<T> = BaseAlias<T[]>;
export interface ExtendsAlias<T> extends BaseAlias<T[]> {
  own: T;
}

export interface NestedArgument<T> {
  nested: Base<T[]>;
}
export interface DefaultArgument<T, List = T[]> {
  own: T;
  list: Base<List>;
}

export interface PartialBase<T> extends Base<Partial<T>> {
  own: T;
}
export interface PartialProperty<T> {
  partial: Partial<T>;
}
export interface OmitBase<T> extends Omit<Base<T[]>, 'other'> {
  own: T;
}

@Route('GenericArguments')
export class GenericArgumentsController extends Controller {
  @Get('SameName')
  public async sameName(): Promise<SameName<string>> {
    return { base: [], own: '' };
  }

  @Get('OtherName')
  public async otherName(): Promise<OtherName<string>> {
    return { base: [], own: '' };
  }

  @Get('Forwarded')
  public async forwarded(): Promise<{ text: Forwarded<string>; number: Forwarded<number> }> {
    return { text: { base: '', own: '' }, number: { base: 0, own: 0 } };
  }

  @Get('Bottom')
  public async bottom(): Promise<Bottom<string>> {
    return { top: [], middle: [], bottom: '' };
  }

  @Get('Swapped')
  public async swapped(): Promise<Swapped<string, number>> {
    return { first: 0, second: '', own: '' };
  }

  @Get('DerivedClass')
  public async derivedClass(): Promise<DerivedClass<string>> {
    return { base: [], own: '' };
  }

  @Get('ForwardingAlias')
  public async forwardingAlias(): Promise<ForwardingAlias<string>> {
    return { base: [] };
  }

  @Get('ExtendsAlias')
  public async extendsAlias(): Promise<ExtendsAlias<string>> {
    return { base: [], own: '' };
  }

  @Get('NestedArgument')
  public async nestedArgument(): Promise<NestedArgument<string>> {
    return { nested: { base: [] } };
  }

  @Get('DefaultArgument')
  public async defaultArgument(): Promise<DefaultArgument<string>> {
    return { own: '', list: { base: [] } };
  }

  @Get('PartialBase')
  public async partialBase(): Promise<PartialBase<Item>> {
    return { base: {}, own: { id: '', count: 0 } };
  }

  @Get('PartialProperty')
  public async partialProperty(): Promise<PartialProperty<Item>> {
    return { partial: {} };
  }

  @Get('OmitBase')
  public async omitBase(): Promise<OmitBase<string>> {
    return { base: [], own: '' };
  }

  @Get('Inferred')
  public async inferred(): Promise<Partial<{ box: Base<Partial<Item>> }>> {
    return {};
  }
}
