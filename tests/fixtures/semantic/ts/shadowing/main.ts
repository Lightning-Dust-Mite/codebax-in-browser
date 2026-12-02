const value = 1;

export function outer(value: number): number {
  function inner(): number {
    return value;
  }
  return inner() + value;
}

export class Box {
  value = 3;
  get(): number {
    return this.value;
  }
}

export function useGlobal(): number {
  return value;
}
