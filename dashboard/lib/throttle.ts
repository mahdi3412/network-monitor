// ابزارهای کند کردن عمدی کارهای شبکه‌ای: هیچ کدی نباید هزاران درخواست هم‌زمان بفرستد.

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// اجرای fn روی آیتم‌ها به‌صورت دسته‌ای: هر دسته حداکثر `size` کار هم‌زمان دارد و بین دسته‌ها `delayMs` مکث می‌شود.
// اگر shouldStop درست برگرداند، دسته‌های بعدی اجرا نمی‌شوند (مثلاً وقتی سقف زمان اسکن تمام شده).
export async function mapInBatches<T, R>(
  items: T[],
  size: number,
  delayMs: number,
  fn: (item: T) => Promise<R>,
  shouldStop?: () => boolean
): Promise<R[]> {
  const results: R[] = [];
  const batchSize = Math.max(1, Math.floor(size));
  for (let i = 0; i < items.length; i += batchSize) {
    if (shouldStop?.()) break;
    const batch = items.slice(i, i + batchSize);
    results.push(...(await Promise.all(batch.map(fn))));
    if (delayMs > 0 && i + batchSize < items.length) await sleep(delayMs);
  }
  return results;
}

// سمافور ساده: حداکثر `max` کار هم‌زمان؛ بقیه در صف می‌مانند
export function createLimiter(max: number) {
  const limit = Math.max(1, Math.floor(max));
  let active = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    if (active >= limit) return;
    const start = queue.shift();
    if (start) {
      active++;
      start();
    }
  };

  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        queue.push(() => {
          task()
            .then(resolve, reject)
            .finally(() => {
              active--;
              next();
            });
        });
        next();
      });
    },
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    }
  };
}
