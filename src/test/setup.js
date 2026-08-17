import '@testing-library/jest-dom';

// jsdom in this setup does not expose localStorage, which the storage utils are
// built on. Provide a minimal in-memory implementation so those can be tested.
if (typeof globalThis.localStorage === 'undefined') {
  let store = new Map();

  const localStorageStub = {
    getItem: (key) => (store.has(String(key)) ? store.get(String(key)) : null),
    setItem: (key, value) => store.set(String(key), String(value)),
    removeItem: (key) => store.delete(String(key)),
    clear: () => store.clear(),
    key: (index) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size;
    },
  };

  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageStub,
    configurable: true,
  });
}
