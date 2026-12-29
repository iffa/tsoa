import { Body, Post, Route } from '@iffa/tsoa-runtime';

export type Locale = 'fi' | 'en';

/** @minLength 3 */
export type TupleText = string;
export type TupleHead = [number];
export type TupleOptional = [string, number?];
export type TupleOpen = [string, ...number[]];
export type TupleTexts = TupleText[];
export type TupleChoice = [number] | [TupleText, number];
export type TupleNested = [...TupleHead, boolean];
export type Appended<T extends unknown[]> = [...T, TupleText];
export type TupleOpenStart = [...string[], number];
export type Around<A extends unknown[], B extends unknown[]> = [...A, boolean, ...B];
export type TupleCycle = [{ next?: [string, ...TupleCycle] }];

export interface SpreadModel {
  first: [...TupleHead, TupleText];
  last: [TupleText, ...TupleHead];
  named: [text: TupleText, ...rest: TupleHead];
  optionalLast: [boolean, ...TupleOptional];
  optionalFirst: [...TupleOptional, boolean];
  openLast: [boolean, ...TupleOpen];
  array: [number, ...TupleTexts];
  nested: [...TupleNested, ...TupleHead];
  generic: Appended<TupleHead>;
  choice: [...TupleChoice, boolean];
  afterRest: [boolean, ...TupleText[], number];
  onlyAfterRest: [...string[], number];
  requiredAfterRest: [boolean, ...TupleOpenStart];
  betweenRests: Around<string[], TupleOpenStart>;
  cycle: TupleCycle;
}

export interface TupleModel {
  pair: [string, number];
  optional: [string, number?];
  namedOptional: [label: string, count?: number];
  rest: [Locale, ...Locale[]];
  namedRest: [head: string, ...tail: number[]];
  nested: [{ id: number }, ...Array<{ id: number }>];
}

export interface TupleBox<T> {
  value: T;
}

const inferredPair = (): [string, boolean] => ['a', true];

@Route('Tuple')
export class TupleController {
  @Post()
  public post(@Body() body: TupleModel): TupleModel {
    return body;
  }

  @Post('Inferred')
  public inferred(@Body() body: { value: ReturnType<typeof inferredPair> }): { value: ReturnType<typeof inferredPair> } {
    return body;
  }

  @Post('Spread')
  public spread(@Body() body: SpreadModel): SpreadModel {
    return body;
  }

  @Post('Boxes')
  public boxes(): { pair: TupleBox<[string, number]>; swapped: TupleBox<[number, string]> } {
    return null as never;
  }
}
