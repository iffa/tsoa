import type { FieldErrors, TsoaRoute, ValidationService } from '@iffa/tsoa-runtime';
import { seeded } from '../utils/random.ts';
import { describeValues } from './describe.ts';
import { ValueGenerator } from './values.ts';

type Service = Pick<ValidationService, 'ValidateParam'>;

export interface Case {
  models: TsoaRoute.Models;
  schema: TsoaRoute.PropertySchema;
  kind: 'valid' | 'almost' | 'hostile';
  seed: number;
  isBodyParam: boolean;
}

/** Builds the case's input again from its seed, so each side gets its own copy of values that no clone preserves. */
export function createInput({ models, schema, kind, seed }: Case): unknown {
  const values = new ValueGenerator(models, seeded(seed));
  return kind === 'hostile' ? values.hostile() : values[kind](schema);
}

/** Everything one validation did: the result, the errors in order, a throw, and what happened to the input. */
export function observe(service: Service, testCase: Case): { accepted: boolean; description: string } {
  const input = createInput(testCase);
  // `errors.earlier` checks that a schema only counts its own errors.
  const errors: FieldErrors = testCase.seed % 5 === 0 ? { earlier: { message: 'earlier' } } : {};
  const earlier = Object.keys(errors).length;
  let result: unknown;
  let thrown = '';
  try {
    result = service.ValidateParam(testCase.schema, input, 'value', errors, testCase.isBodyParam, testCase.seed % 3 === 0 ? 'body.' : undefined);
  } catch (error) {
    thrown = error instanceof RangeError ? 'RangeError' : String(error);
  }
  // Running out of stack happens at a depth that depends on frame sizes, so what it left behind is not part of the contract.
  const description = thrown === 'RangeError' ? thrown : [describeValues(result, input, errors), thrown].join('\n');
  return { accepted: !thrown && Object.keys(errors).length === earlier, description };
}
