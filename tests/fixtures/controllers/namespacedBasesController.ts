import { Controller, Get, Route } from '@iffa/tsoa-runtime';
import * as Bases from '../namespacedBases';

// eslint-disable-next-line @typescript-eslint/no-namespace
namespace Local {
  export interface Base {
    base: string;
  }
  export interface GenericBase<T> {
    base: T;
  }
  export class BaseClass {
    base!: string;
  }
  // eslint-disable-next-line @typescript-eslint/no-namespace
  export namespace Inner {
    export interface Base {
      inner: number;
    }
  }
}

export interface ExtendsInterface extends Local.Base {
  own: string;
}
export interface ExtendsNested extends Local.Inner.Base {
  own: string;
}
export interface ExtendsGeneric extends Local.GenericBase<number> {
  own: string;
}
export interface ForwardsArgument<T> extends Local.GenericBase<T> {
  own: string;
}
export interface ExtendsSeveral extends Local.Base, Local.Inner.Base {
  own: string;
}
export class ExtendsClass extends Local.BaseClass {
  own!: string;
}
export interface ExtendsImported extends Bases.Base {
  own: string;
}
export interface ExtendsImportedGeneric extends Bases.GenericBase<Bases.Base> {
  own: string;
}
export interface ExtendsImportedNested extends Bases.Inner.Base {
  own: string;
}
export class ExtendsImportedClass extends Bases.GenericBaseClass<number> {
  own!: string;
}

@Route('NamespacedBases')
export class NamespacedBasesController extends Controller {
  @Get('Interface')
  public async extendsInterface(): Promise<ExtendsInterface> {
    return { base: '', own: '' };
  }

  @Get('Nested')
  public async extendsNested(): Promise<ExtendsNested> {
    return { inner: 0, own: '' };
  }

  @Get('Generic')
  public async extendsGeneric(): Promise<ExtendsGeneric> {
    return { base: 0, own: '' };
  }

  @Get('Forwarded')
  public async forwardsArgument(): Promise<ForwardsArgument<boolean>> {
    return { base: true, own: '' };
  }

  @Get('Several')
  public async extendsSeveral(): Promise<ExtendsSeveral> {
    return { base: '', inner: 0, own: '' };
  }

  @Get('Class')
  public async extendsClass(): Promise<ExtendsClass> {
    return { base: '', own: '' };
  }

  @Get('Imported')
  public async extendsImported(): Promise<ExtendsImported> {
    return { imported: '', own: '' };
  }

  @Get('ImportedGeneric')
  public async extendsImportedGeneric(): Promise<ExtendsImportedGeneric> {
    return { base: { imported: '' }, own: '' };
  }

  @Get('ImportedNested')
  public async extendsImportedNested(): Promise<ExtendsImportedNested> {
    return { inner: true, own: '' };
  }

  @Get('ImportedClass')
  public async extendsImportedClass(): Promise<ExtendsImportedClass> {
    return { base: 0, own: '' };
  }
}
