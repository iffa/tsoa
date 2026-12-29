import { Readable } from 'node:stream';
import { Body, Controller, Extension, Get, Hidden, Post, Query, Route } from '@iffa/tsoa-runtime';

/** @extension {"x-model": "interface"} */
export interface ExtendedInterface {
  nested: SharedModel;
}

/** @extension {"x-model": "ignored", "x-merged": true} */
export interface ExtendedInterface {
  second: string;
}

@Extension('x-model', 'class')
export class ExtendedClass {
  public value!: string;
}

/** @extension {"x-model": "alias"} */
export type ExtendedAlias = { value: string };

/** @extension {"x-model": "enum"} */
export enum ExtendedEnum {
  A = 'a',
}

interface SharedModel {
  shared: string;
}

interface HiddenModel {
  nested: HiddenNestedModel;
  shared: SharedModel;
}

interface HiddenNestedModel {
  value: string;
}

enum HiddenFlag {
  On = 'on',
}

interface TitledModel {
  /** @title Property title */
  value: SharedModel;
}

export interface SpecDetailsModel {
  extendedInterface: ExtendedInterface;
  extendedClass: ExtendedClass;
  extendedAlias: ExtendedAlias;
  extendedEnum: ExtendedEnum;
  partial: Partial<TitledModel>;
}

@Route('SpecDetails')
export class SpecDetailsController extends Controller {
  @Post()
  public async post(@Body() _body: SpecDetailsModel): Promise<void> {
    //
  }

  @Hidden()
  @Post('Hidden')
  public async hidden(@Body() _body: HiddenModel): Promise<void> {
    //
  }

  @Get('Dates')
  public async dates(@Query() _parts = new Date(2018, 1, 15), @Query() _timestamp = new Date(1000), @Hidden() @Query() _flag?: HiddenFlag): Promise<void> {
    //
  }

  @Get('NodeStream')
  public async nodeStream(): Promise<NodeJS.ReadableStream> {
    return Readable.from('');
  }
}
