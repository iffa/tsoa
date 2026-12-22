import { seeded } from '../tests/utils/random.ts';

export const quantile = (values: readonly number[], q: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (position - low);
};

export const median = (values: readonly number[]) => quantile(values, 0.5);

export interface Comparison {
  before: number;
  after: number;
  /** after / before */
  ratio: number;
  low: number;
  high: number;
}

export interface Round {
  /** Rounds of the same process pair share its compiled code and memory layout. */
  pair: number;
  before: readonly number[];
  after: readonly number[];
}

/**
 * Compares paired rounds. Each round holds the samples both builds took right after each other, so load on
 * the machine hits both. The confidence interval resamples process pairs and then the rounds inside each,
 * because a build can get lucky with one process and samples inside one round share their noise.
 */
export function compare(rounds: readonly Round[], summary: (values: readonly number[]) => number = median): Comparison {
  const random = seeded(1);
  const evaluate = (picked: readonly Round[]) => {
    const before = summary(picked.flatMap(round => round.before));
    const after = summary(picked.flatMap(round => round.after));
    // With one sample a side per round, the median of the ratios keeps the pairing that pooling would lose.
    const paired = picked.every(round => round.before.length === 1 && round.after.length === 1);
    return { before, after, ratio: paired ? median(picked.map(round => round.after[0] / round.before[0])) : after / before };
  };
  const pairs = [...Map.groupBy(rounds, round => round.pair).values()];
  const ratios = Array.from({ length: 1000 }, () => {
    const picked = pairs.map(() => random.pick(pairs)).flatMap(members => members.map(() => random.pick(members)));
    return evaluate(picked).ratio;
  });
  return { ...evaluate(rounds), low: quantile(ratios, 0.025), high: quantile(ratios, 0.975) };
}
