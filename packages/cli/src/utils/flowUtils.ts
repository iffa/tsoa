/** `createError` only runs on failure, because an error with a node reads the source around it. */
export function throwUnless(condition: unknown, createError: () => Error): asserts condition {
  if (!condition) throw createError();
}
