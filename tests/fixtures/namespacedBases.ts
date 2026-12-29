export interface Base {
  imported: string;
}
export interface GenericBase<T> {
  base: T;
}
export class GenericBaseClass<T> {
  base!: T;
}
// eslint-disable-next-line @typescript-eslint/no-namespace
export namespace Inner {
  export interface Base {
    inner: boolean;
  }
}
