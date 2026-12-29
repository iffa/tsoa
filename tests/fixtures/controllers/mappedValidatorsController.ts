import { Controller, Get, Route } from '@iffa/tsoa-runtime';

/** @minLength 3 */
export type ShortText = string;
/** @isInt */
export type WholeNumber = number;

export type OrNull<T> = { [K in keyof T]: T[K] | null };
export type ListedOrNull<T> = { [K in keyof T]: Array<T[K]> | null };
export type Present<T> = { [K in keyof T]-?: T[K] | null };
export type Texts<T> = { [K in keyof T]: string };
export type OrText<T> = { [K in keyof T]: T[K] | string };
export type Inferred<T> = { [K in keyof T]: T[K] extends infer V ? V : never };
export type Or<T, D = undefined> = { [K in keyof T]: T[K] | D };
export type Lengths<T> = { [K in keyof T]: number };
export type Swapped<T, U extends { [K in keyof T]: unknown }> = { [K in keyof T]: U[K] | null };
export type AsNumber<T> = T extends ShortText[] ? number[] : never;

export interface Contact {
  text: ShortText;
  texts: ShortText[];
}
export class ContactClass {
  constructor(public text: ShortText) {}
}
export interface Entry<X> {
  value: X;
  values: X[];
}

export interface Plain {
  text: string;
}
export interface Single<X> {
  value: X;
}
export type Head = [number];

export interface GenericMaps<X> {
  partialArray: Partial<X[]>;
  nullableArray: OrNull<X[]>;
  partialTuple: Partial<[X, number]>;
  nullableEntry: OrNull<Entry<X>>;
  partialEntry: Partial<Entry<X>>;
}

export interface MappedValidators {
  nullableArray: OrNull<ShortText[]>;
  nullableTuple: OrNull<[ShortText, WholeNumber]>;
  nullableObject: OrNull<Contact>;
  nullableLiteral: OrNull<{ text: ShortText }>;
  listed: ListedOrNull<Contact>;
  present: Present<{ text?: ShortText }>;
  union: Readonly<ShortText[] | WholeNumber[]>;
  classParameter: Partial<ContactClass>;
  inferred: Inferred<Contact>;
  orDefault: Or<Contact>;
  openTuple: Readonly<[ShortText, ...string[], number]>;
  generic: GenericMaps<ShortText>;

  /** The rules of an alias don't belong to these. */
  otherType: OrNull<Lengths<Contact>>;
  // eslint-disable-next-line @typescript-eslint/no-duplicate-type-constituents
  sameElement: Readonly<ShortText[] | string[]>;
  // eslint-disable-next-line @typescript-eslint/no-duplicate-type-constituents
  sameEntry: OrNull<Single<ShortText> | Single<string>>;
  otherEntry: OrNull<Single<{ text: ShortText } | WholeNumber> | Single<number>>;
  replaced: Texts<Contact>;
  replacedElement: Texts<ShortText[]>;
  replacedFirst: OrNull<Texts<Contact>>;
  widened: OrText<ShortText[]>;
  spreadTuple: Partial<[...Head, ShortText]>;
  sameName: Partial<{ inner: OrNull<{ text: ShortText }> }>;
  sameNameWithoutRules: OrNull<{ text: string }>;
  otherObject: Swapped<Contact, Plain & { texts: string[] }>;
  otherSource: Swapped<ShortText[], string[]>;
  conditionalMember: OrNull<ShortText[] | AsNumber<ShortText[]>>;
}

@Route('MappedValidators')
export class MappedValidatorsController extends Controller {
  @Get()
  public async get(): Promise<MappedValidators> {
    throw new Error('Only the spec is tested');
  }
}
