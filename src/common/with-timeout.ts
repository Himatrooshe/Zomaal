/** Rejects when `work` takes longer than `ms`. The work itself is not stopped. */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`No answer within ${ms} ms`)),
      ms,
    );
  });
  try {
    // The race also handles an error that arrives once the work is late.
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
