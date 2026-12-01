export interface Shape {
  area(): number;
}
export type Id = string | number;

export class Sq implements Shape {
  constructor(private s: number) {}
  area(): number {
    return this.s * this.s;
  }
}

export function total(shapes: Shape[], id: Id): number {
  return shapes.reduce((n, s) => n + s.area(), 0) + (typeof id === "number" ? id : 0);
}
