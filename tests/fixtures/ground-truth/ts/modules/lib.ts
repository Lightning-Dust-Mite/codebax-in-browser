export function add(a: number, b: number): number {
  return a + b;
}
export const k: string = "k";
export class C<T> {
  m(x: T): void {}
}
export interface I { p: number }
export type U = string | number;
export enum E { A, B }
export function o(x: string): string;
export function o(x: number): number;
export function o(x: any): any { return x; }
