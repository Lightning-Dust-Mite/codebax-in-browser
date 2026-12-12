const x = 1;
function f(): number {
  const x = 2;
  return x;
}
export const y: number = x + f();
