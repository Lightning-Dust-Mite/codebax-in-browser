// Deliberately broken file: proves the CI tier fails on a type error and a lint error in tools. Never merged.
export const n: number = "not a number";
export function f(a: any) {
  var unused = 1;
  return a == null;
}
