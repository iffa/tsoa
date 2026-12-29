export type Literal = string | number | boolean | null;

/** Finds a literal by value or by text. An earlier group wins, and within a group a value wins over its text. */
class LiteralIndex {
  private readonly values = new Map<unknown, Literal>();
  private readonly texts = new Map<string, { group: Literal[]; literals: Literal[] }>();

  constructor(groups: Literal[][]) {
    for (const group of groups) {
      for (const literal of group) {
        if (!this.values.has(literal)) {
          this.values.set(literal, literal);
        }
        const known = this.texts.get(String(literal));
        if (!known) {
          this.texts.set(String(literal), { group, literals: [literal] });
        } else if (known.group === group) {
          known.literals.push(literal);
        }
      }
    }
  }

  public find(value: unknown, byText: boolean): Literal | undefined {
    if (!byText) {
      return this.values.get(value);
    }
    const literals = this.texts.get(String(value))?.literals;
    return literals?.find(literal => literal === value) ?? literals?.[0];
  }
}

/** A short list is quicker to walk than to look up. */
export const MAX_WALKED_LITERALS = 8;

const indexes = new WeakMap<object, LiteralIndex>();

/** The index of a schema's literals, made once for the object that holds them. */
export function literalIndexOf(owner: object, groups: () => Literal[][]): LiteralIndex {
  let index = indexes.get(owner);
  if (!index) {
    index = new LiteralIndex(groups());
    indexes.set(owner, index);
  }
  return index;
}
