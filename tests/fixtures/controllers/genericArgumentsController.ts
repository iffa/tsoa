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

export class InitializedClass<T> {
  list = [] as T[];
}

export interface Stamp {
  at: string;
}
export class OptionalClass {
  stamp?: Partial<Stamp>;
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

/** Has the name of the type parameter in `Partial<T>`. */
export interface T {
  model: string;
}

export interface Box<T> {
  value: T;
}
export interface IndexedAccess<T> {
  indexed: Box<T[]>['value'];
}

export class Serialized<T> {
  raw!: T;
  public toJSON(): { json: T } {
    return { json: this.raw };
  }
}
export class DerivedSerialized<T> extends Serialized<T[]> {
  own!: T;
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

  @Get('ModelNamedT')
  public async modelNamedT(): Promise<Partial<{ list: T[] }>> {
    return {};
  }

  @Get('IndexedAccess')
  public async indexedAccess(): Promise<IndexedAccess<string>> {
    return { indexed: [] };
  }

  @Get('DerivedSerialized')
  public async derivedSerialized(): Promise<DerivedSerialized<string>> {
    return new DerivedSerialized<string>();
  }

  @Get('PartialPrimitive')
  public async partialPrimitive(): Promise<{ text: PartialProperty<string>; flag: PartialProperty<boolean> }> {
    return { text: { partial: '' }, flag: { partial: true } };
  }

  @Get('InferredReturn')
  public async inferredReturn() {
    return [await this.partialBase()];
  }

  @Get('InitializedClass')
  public async initializedClass(): Promise<InitializedClass<string>> {
    return { list: [] };
  }

  @Get('OptionalClass')
  public async optionalClass(): Promise<OptionalClass> {
    return {};
  }
}
