import { expect } from 'chai';
import 'mocha';
import * as current from '@iffa/tsoa-runtime';
import * as published from 'tsoa-runtime-published';
import { seeded } from '../utils/random.ts';
import { observe, type Case } from './compare.ts';
import { createModels } from './schemas.ts';

/** Seeds that found a difference once. They run every time. */
const savedSeeds: number[] = [];

const modes = ['silently-remove-extras', 'throw-on-extras', 'ignore'] as const;
const kinds = ['valid', 'almost', 'hostile'] as const;

/** Bigger cases take too long to compare. They stop here and are skipped. */
const mostCalls = 20_000;

let calls = 0;
const { prototype } = published.ValidationService;
const validateParam = Reflect.get<typeof prototype, 'ValidateParam'>(prototype, 'ValidateParam');
prototype.ValidateParam = function (...parameters) {
  if (++calls > mostCalls) {
    throw new Error('too many calls');
  }
  return validateParam.apply(this, parameters);
};

/** Runs one set of models through both versions, and returns how many inputs they accepted. */
function compareSeed(seed: number) {
  const models = createModels(seeded(seed));
  let accepted = 0;
  let cases = 0;
  for (const noImplicitAdditionalProperties of modes) {
    for (const bodyCoercion of [true, false]) {
      const config = { noImplicitAdditionalProperties, bodyCoercion };
      const before = new published.ValidationService(models, config);
      const after = new current.ValidationService(models, config);
      for (const ref of Object.keys(models)) {
        for (const kind of kinds) {
          const testCase: Case = { models, schema: { ref, required: true }, kind, seed: seed * 1000 + cases++, isBodyParam: cases % 2 === 0 };
          calls = 0;
          const expected = observe(before, testCase);
          if (calls > mostCalls) {
            continue;
          }
          expect(observe(after, testCase).description, `seed ${seed}, ${ref}, ${kind}, case ${testCase.seed}, ${JSON.stringify(config)}`).to.equal(expected.description);
          accepted += Number(expected.accepted);
        }
      }
    }
  }
  return accepted / cases;
}

/**
 * The published version is the reference: same result, same errors in the same order, same changes to the input.
 * When a change of behavior is intended, publish it and raise the version of `tsoa-runtime-published`.
 */
describe('Validation, compared with the published version', () => {
  it('loads two different builds', () => {
    expect(published.ValidationService).not.to.equal(current.ValidationService);
  });

  it('agrees on random models and inputs', function () {
    this.timeout(60_000);
    const first = Number(process.env.DIFFERENTIAL_SEED ?? 1);
    const shares = Array.from({ length: Number(process.env.DIFFERENTIAL_RUNS ?? 40) }, (_, index) => compareSeed(first + index));
    // Inputs that all fail, or all pass, would compare very little.
    expect(shares.reduce((sum, share) => sum + share, 0) / shares.length).to.be.within(0.2, 0.8);
  });

  savedSeeds.forEach(seed => it(`agrees on seed ${seed}`, () => void compareSeed(seed)));
});
