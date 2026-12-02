export interface Box<T> {
  value: T;
  map<U>(f: (t: T) => U): Box<U>;
}

export function make<T>(value: T): Box<T> {
  return {
    value,
    map: (f) => make(f(value)),
  };
}

export function over(x: number): number;
export function over(x: string): string;
export function over(x: any): any {
  return x;
}

const b = make(1).map((n) => n + 1);
over(1);
over("a");
export { b };
