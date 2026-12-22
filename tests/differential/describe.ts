/**
 * Writes out everything a caller could observe about some values: types, prototypes, key order, property
 * flags, and which objects are the same object. Two results are equal only if their descriptions are.
 */
export function describeValues(...values: unknown[]): string {
  const seen = new Map<object, number>();

  const describe = (value: unknown): string => {
    if (typeof value === 'string') {
      return JSON.stringify(value);
    }
    if (typeof value === 'number') {
      return Object.is(value, -0) ? '-0' : String(value);
    }
    if (typeof value === 'function') {
      return 'function';
    }
    if (typeof value !== 'object' || value === null) {
      return `${typeof value}:${String(value)}`;
    }
    const known = seen.get(value);
    if (known !== undefined) {
      return `#${known}`;
    }
    seen.set(value, seen.size);
    const id = `#${seen.size - 1}=`;
    if (value instanceof Date) {
      return `${id}Date(${value.getTime()})`;
    }
    if (Buffer.isBuffer(value)) {
      return `${id}Buffer(${value.toString('hex')})`;
    }
    if (value instanceof RegExp) {
      return `${id}${value}`;
    }
    const prototype = Object.getPrototypeOf(value) as object | null;
    const kind =
      prototype === Object.prototype
        ? ''
        : prototype === null
          ? 'null-prototype'
          : prototype === Array.prototype
            ? 'Array'
            : `prototype ${prototype.constructor?.name === 'Object' ? describe(prototype) : prototype.constructor?.name}`;
    const members = Reflect.ownKeys(value)
      .filter(key => !(Array.isArray(value) && key === 'length'))
      .map(key => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
        const flags = descriptor.enumerable && descriptor.writable && descriptor.configurable ? '' : `[${descriptor.enumerable},${descriptor.writable},${descriptor.configurable}]`;
        return `${String(key)}${flags}:${'value' in descriptor ? describe(descriptor.value) : 'accessor'}`;
      });
    return `${id}${kind}{${members.join(',')}}${Array.isArray(value) ? value.length : ''}`;
  };

  return values.map(describe).join('\n');
}
