/** A diagnostic safe to display without serializing upstream request details. */
export class OrderError extends Error {}

export function diagnostic(error: unknown, fallback: string): string {
  return error instanceof OrderError ? error.message : fallback;
}

export async function within<T>(promise: Promise<T>, ms: number, operation: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new OrderError(operation + ' timed out after ' + ms + ' ms')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
