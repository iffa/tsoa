type Constructor = new (...args: any[]) => object;

export function versioned<T extends Constructor>(Base: T) {
  return class extends Base {
    version = 1;
  };
}
