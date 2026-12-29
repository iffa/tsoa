import { KEPT_LENGTH, shortenPath } from './errorPath';
import type { FieldErrors } from './templateHelpers';

/** What validating a value against a ref gave. `failures` is how many errors that counted, and `errors` holds them by path or masked path. */
export interface RefOutcome {
  value: unknown;
  failures: number;
  errors: Map<string, FieldErrors>;
}

const escapeOnce = (text: string) => JSON.stringify(text).slice(1, -1);

/** Two characters of a pair are one that JSON doesn't escape. */
// eslint-disable-next-line no-control-regex
const ESCAPED = /["\\\u0000-\u001f]|\p{Surrogate}/gu;

const maskPart = (part: string) => {
  const escaped = (part.match(ESCAPED) ?? []).sort().join('');
  return '\uffff'.repeat(part.length - escaped.length) + escaped;
};

/**
 * A stand-in for every path of the same length and JSON escapes. Messages quote paths and are cut by length, so the
 * errors of two such paths differ only in the path. U+FFFF is not a character, so other text doesn't hold runs of it.
 * The escapes go last, because where they are makes no difference. A shortened path keeps the first part.
 */
export const maskPath = (path: string) => maskPart(path.slice(0, KEPT_LENGTH)) + maskPart(path.slice(KEPT_LENGTH));

/** Swaps one path for another of the same shape in a text. A summary quotes the errors below it as JSON, which escapes their paths once more per level. */
function swapPath(text: string, from: string, to: string): string {
  for (; from.length <= text.length; from = escapeOnce(from), to = escapeOnce(to)) {
    text = text.replaceAll(from, () => to);
    if (escapeOnce(from) === from) {
      break;
    }
  }
  return text;
}

/** The hash that ends a shortened path. */
const PATH_HASH = /(?<=\.\.\.)[\w-]{43}/g;

/**
 * Shared by a ValidationService and the child services it creates for intersections. While the outermost union or
 * intersection that contains others is validated, every branch reads one snapshot of its value. No branch writes to
 * the snapshot, so a node of it stands for the value at that position and its outcomes can be reused.
 */
export class BranchMemo {
  public active = false;
  /** The value of the outermost union or intersection, and the copy that its branches read. */
  public source: unknown;
  public snapshot: unknown;
  /** Whether to remember outcomes. A value whose members match at once has none to reuse, so this waits for a member with nested branches to be done. */
  public recording = false;
  /** How often a ref that can branch was validated. */
  public visits = 0;
  public outcomes: Map<string, Map<object, RefOutcome>> | undefined;
  public retained: Map<object, { source: object; count: number }> | undefined;
  /** The masked paths that were shortened, by the hash in their short form. */
  public shortened: Map<string, string> | undefined;

  public outcomesOf(ref: string, mode: string): Map<object, RefOutcome> {
    const key = `${mode} ${ref}`;
    this.outcomes ??= new Map();
    let outcomes = this.outcomes.get(key);
    if (!outcomes) {
      outcomes = new Map();
      this.outcomes.set(key, outcomes);
    }
    return outcomes;
  }

  public shorten(path: string): string {
    const short = shortenPath(path);
    if (short !== path && path.startsWith('\uffff')) {
      (this.shortened ??= new Map()).set(short.slice(-43), path);
    }
    return short;
  }

  /** Errors found under the masked path, as they read under the path itself. */
  public moveErrors(errors: FieldErrors, mask: string, path: string): FieldErrors {
    const hashes = new Map<string, string>();
    const move = (text: string): string => {
      // Hashes come first: the path can hold one of its own, which has to stay.
      const rehashed = text.replace(PATH_HASH, hash => {
        const full = this.shortened?.get(hash);
        const moved = hashes.get(hash) ?? (full ? this.shorten(move(full)).slice(-43) : hash);
        hashes.set(hash, moved);
        return moved;
      });
      const swapped = swapPath(rehashed, mask, path);
      return mask.length > KEPT_LENGTH ? swapPath(swapped, `${mask.slice(0, KEPT_LENGTH)}...`, `${path.slice(0, KEPT_LENGTH)}...`) : swapped;
    };

    return Object.fromEntries(Object.entries(errors).map(([field, error]) => [move(field), { ...error, message: move(error.message) }]));
  }
}
