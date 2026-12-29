const compiled = new Map<string, RegExp>();

/**
 * The expression for a `@pattern`. OpenAPI patterns are unicode, so `\p{L}` matches any letter. An expression
 * that is only valid without the unicode flag, such as `a\-b`, compiles without it.
 */
export function patternRegExp(pattern: string): RegExp {
  let expression = compiled.get(pattern);
  if (!expression) {
    try {
      expression = new RegExp(pattern, 'u');
    } catch {
      expression = new RegExp(pattern);
    }
    compiled.set(pattern, expression);
  }
  return expression;
}
