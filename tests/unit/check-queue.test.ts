import { describe, expect, it } from "vitest";
import { createCheckQueue } from "../../src/lib/check-queue";

describe("check queue", () => {
  it("caps concurrency and tracks completed/failed counts", async () => {
    const queue = createCheckQueue(2);
    let active = 0;
    let peak = 0;
    const makeTask = (val: number) => async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return val;
    };

    const results = await Promise.all([
      queue.enqueue(makeTask(1)),
      queue.enqueue(makeTask(2)),
      queue.enqueue(makeTask(3)),
    ]);
    expect(results).toEqual([1, 2, 3]);
    expect(peak).toBeLessThanOrEqual(2);
    expect(queue.getStatus()).toMatchObject({ queued: 0, running: 0, completed: 3, failed: 0 });

    await expect(
      queue.enqueue(() => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(queue.getStatus().failed).toBe(1);
  });

  it("cancels queued pending tasks cleanly", async () => {
    const queue = createCheckQueue(1);
    const first = queue.enqueue(() => new Promise((r) => setTimeout(() => r("ok"), 20)));
    const second = queue.enqueue(() => "never");
    const secondCheck = expect(second).rejects.toThrow("Check cancelled");
    expect(queue.cancelPending()).toBe(1);
    await expect(first).resolves.toBe("ok");
    await secondCheck;
  });
});
