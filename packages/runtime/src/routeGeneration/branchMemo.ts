import type { FieldErrors } from './templateHelpers';

/** What validating a value against a ref gave. `failures` is how many errors that counted, and `errors` holds them by path or masked path. */
export interface RefOutcome {
  value: unknown;
  failures: number;
  errors: Map<string, FieldErrors>;
}

const escapeOnce = (text: string) => JSON.stringify(text).slice(1, -1);

/**
 * A stand-in for every path of the same length and JSON escapes. Messages quote paths and are cut by length, so the
 * errors of two such paths differ only in the path. U+FFFF is not a character, so other text doesn't hold runs of it.
 */
export function maskPath(path: string): string {
  // eslint-disable-next-line no-control-regex
  return path.replace(/[^"\\\u0000-\u001f\ud800-\udfff]/g, '\uffff');
}

/** Errors found under the masked path, as they read under the path itself. */
export function moveErrors(errors: FieldErrors, mask: string, path: string): FieldErrors {
  const moved: FieldErrors = {};
  for (const [field, error] of Object.entries(errors)) {
    let { message } = error;
    // A summary quotes the errors below it as JSON, which escapes their paths once more per level.
    for (let from = mask, to = path; from.length <= message.length; from = escapeOnce(from), to = escapeOnce(to)) {
      message = message.replaceAll(from, () => to);
      if (escapeOnce(from) === from) {
        break;
      }
    }
    moved[path + field.slice(mask.length)] = { ...error, message };
  }
  return moved;
}

/**
 * Shared by a ValidationService and the child services it creates for intersections. While the outermost union or
 * intersection that contains others is validated, every branch reads one snapshot of its value. No branch writes to
 * the snapshot, so a node of it stands for the value at that position and its outcomes can be reused.
 */
export class BranchMemo {
  public active = false;
  /** Whether to remember outcomes. A value whose members match at once has none to reuse, so this waits for a member with nested branches to be done. */
  public recording = false;
  /** How often a ref that can branch was validated. */
  public visits = 0;
  private outcomes = new Map<string, Map<object, RefOutcome>>();
  private retained = new Map<object, { source: object; count: number }>();

  /** Refs that the generated routes declare are finite, so this holds one map per ref and extras mode. */
  public outcomesOf(ref: string, mode: string): Map<object, RefOutcome> {
    const key = `${mode} ${ref}`;
    let outcomes = this.outcomes.get(key);
    if (!outcomes) {
      outcomes = new Map();
      this.outcomes.set(key, outcomes);
    }
    return outcomes;
  }

  public getRetained(source: object, clean: object): number | undefined {
    const known = this.retained.get(clean);
    return known?.source === source ? known.count : undefined;
  }

  public setRetained(source: object, clean: object, count: number): void {
    this.retained.set(clean, { source, count });
  }

  public close(): void {
    this.active = false;
    this.recording = false;
    if (this.outcomes.size > 0) {
      this.outcomes = new Map();
    }
    if (this.retained.size > 0) {
      this.retained = new Map();
    }
  }
}
