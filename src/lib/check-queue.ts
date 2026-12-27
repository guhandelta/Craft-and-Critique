export const MAX_CONCURRENT_CHECKS = 2;

export type CheckQueueStatus = {
  queued: number;
  running: number;
  completed: number;
  failed: number;
};

type QueuedJob = {
  run: () => void;
  reject: (reason: unknown) => void;
};

export function createCheckQueue(maxConcurrency = MAX_CONCURRENT_CHECKS) {
  const limit = Math.max(1, Math.floor(maxConcurrency));
  const queue: QueuedJob[] = [];
  let running = 0;
  let completed = 0;
  let failed = 0;

  const pump = () => {
    while (running < limit && queue.length > 0) {
      const job = queue.shift()!;
      running++;
      job.run();
    }
  };

  return {
    enqueue<T>(task: () => Promise<T> | T): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        queue.push({
          reject,
          run: () => {
            Promise.resolve()
              .then(task)
              .then(
                (value) => {
                  completed++;
                  resolve(value);
                },
                (err: unknown) => {
                  failed++;
                  reject(err);
                },
              )
              .finally(() => {
                running--;
                pump();
              });
          },
        });
        pump();
      });
    },
    getStatus(): CheckQueueStatus {
      return { queued: queue.length, running, completed, failed };
    },
    cancelPending(): number {
      const count = queue.length;
      while (queue.length > 0) {
        queue.shift()!.reject(new Error("Check cancelled"));
      }
      return count;
    },
  };
}
