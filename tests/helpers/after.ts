let pending: Promise<unknown>[] = [];

/** Stand-in for Next's `after()`: starts the work, `flushAfter` awaits it. */
export function after(task: () => unknown): void {
  pending.push(Promise.resolve().then(task));
}

export async function flushAfter(): Promise<void> {
  while (pending.length > 0) {
    const batch = pending;
    pending = [];
    await Promise.all(batch);
  }
}
