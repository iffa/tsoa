import { Controller, Get, Route } from '@iffa/tsoa-runtime';

export interface MappedItem {
  id: string;
}

export interface MappedBox<T> {
  value: T;
}

export type Nullable<T> = { [K in keyof T]: T[K] | null };
export type DeepPartial<T> = { [K in keyof T]?: DeepPartial<T[K]> };

/**
 * @format email
 * @minLength 3
 */
export type MappedEmail = string;
/** @isInt */
export type MappedInt = number;
export type MappedEmails = MappedEmail[];

export interface MappedArrays {
  argument: MappedBox<Partial<string[]>>;
  partial: Partial<string[]>;
  required: Required<string[]>;
  // eslint-disable-next-line @typescript-eslint/array-type
  readonly: Readonly<string[]>;
  readonlySource: Partial<readonly string[]>;
  nullable: Nullable<string[]>;
  models: Partial<MappedItem[]>;
  union: Readonly<string[] | number[]>;
  deep: DeepPartial<{ items: MappedItem[] }>;
  partialTuple: Partial<[string, number]>;
  requiredTuple: Required<[string, number?]>;
  readonlyTuple: Readonly<[string, number]>;
  nullableTuple: Nullable<[string, number]>;
  restTuple: Readonly<[string, ...number[]]>;
  emptyTuple: Readonly<[]>;
  emails: Partial<MappedEmail[]>;
  aliasedEmails: Partial<MappedEmails>;
  emailObjects: Partial<Array<{ email: MappedEmail }>>;
  emailTuple: Partial<[MappedEmail, MappedInt]>;
  emailRestTuple: Readonly<[string, ...MappedEmail[]]>;
}

@Route('MappedArrays')
export class MappedArrayController extends Controller {
  @Get()
  public async get(): Promise<MappedArrays> {
    throw new Error('Only the spec is tested');
  }
}
