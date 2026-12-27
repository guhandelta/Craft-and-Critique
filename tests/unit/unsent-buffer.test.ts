import { describe, expect, it } from "vitest";
import { DEFAULT_INSTANCE_ID } from "../../src/lib/board";
import type { Operation } from "../../src/lib/protocol";
import {
  clearUnsentOps,
  enqueueUnsentOp,
  loadUnsentOps,
  MAX_UNSENT_OPS,
  removeUnsentOp,
  saveUnsentOps,
  unsentBufferKey,
  type StorageLike,
} from "../../src/lib/unsent-buffer";

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

const makeOp = (id: string, width = 400): Operation => ({
  schemaVersion: 4,
  id,
  type: "resize-instance",
  instanceId: DEFAULT_INSTANCE_ID,
  width,
});

describe("unsent-edit buffer", () => {
  it("builds namespaced keys per board and user", () => {
    expect(unsentBufferKey("b1", "u1")).toBe("craft-unsent-ops-v2:b1:u1");
  });

  it("handles null and throwing storage gracefully", () => {
    const broken: StorageLike = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadUnsentOps(null, "k")).toEqual([]);
    expect(loadUnsentOps(broken, "k")).toEqual([]);
    expect(saveUnsentOps(null, "k", [makeOp("1")])).toBe(false);
    expect(saveUnsentOps(broken, "k", [makeOp("1")])).toBe(false);
    expect(saveUnsentOps(broken, "k", [])).toBe(false);
  });

  it("ignores corrupt JSON and non-array payloads", () => {
    const storage = createMemoryStorage();
    storage.setItem("k", "{bad");
    expect(loadUnsentOps(storage, "k")).toEqual([]);
    storage.setItem("k", JSON.stringify({ not: "array" }));
    expect(loadUnsentOps(storage, "k")).toEqual([]);
    storage.setItem("k", JSON.stringify([makeOp("valid"), { bad: true }]));
    expect(loadUnsentOps(storage, "k")).toEqual([makeOp("valid")]);
  });

  it("enqueues, deduplicates, caps length, removes, and clears", () => {
    const storage = createMemoryStorage();
    const key = unsentBufferKey("b1", "u1");
    expect(enqueueUnsentOp(storage, key, makeOp("op-1", 360))).toHaveLength(1);
    expect(enqueueUnsentOp(storage, key, makeOp("op-1", 440))).toEqual([makeOp("op-1", 440)]);
    expect(removeUnsentOp(storage, key, "op-1")).toEqual([]);
    expect(storage.getItem(key)).toBeNull();

    for (let i = 0; i < MAX_UNSENT_OPS + 15; i++) {
      enqueueUnsentOp(storage, key, makeOp(`op-${i}`));
    }
    const loaded = loadUnsentOps(storage, key);
    expect(loaded).toHaveLength(MAX_UNSENT_OPS);
    expect(loaded[0].id).toBe("op-15");

    clearUnsentOps(storage, key);
    expect(storage.getItem(key)).toBeNull();
  });
});
