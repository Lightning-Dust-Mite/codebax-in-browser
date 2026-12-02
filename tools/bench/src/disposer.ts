/** LIFO async cleanup stack. Every disposer runs even if an earlier one throws; failures are returned, not swallowed. */
export class Disposer {
  readonly #stack: Array<{ label: string; fn: () => void | Promise<void> }> = [];

  add(label: string, fn: () => void | Promise<void>): void {
    this.#stack.push({ label, fn });
  }

  async disposeAll(): Promise<Array<{ label: string; error: unknown }>> {
    const failures: Array<{ label: string; error: unknown }> = [];
    for (let item = this.#stack.pop(); item !== undefined; item = this.#stack.pop()) {
      try {
        await item.fn();
      } catch (error) {
        failures.push({ label: item.label, error });
      }
    }
    return failures;
  }
}
