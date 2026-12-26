import { defineConfig, exports } from "cf/config";

export default defineConfig({
  worker: {
    name: "craft-and-critique",
    entrypoint: "./src/worker.ts",
    compatibilityDate: "2026-12-20",
    compatibilityFlags: ["nodejs_compat"],
    exports: {
      BoardRoom: exports.durableObject({ storage: "sqlite" }),
      ComponentRegistry: exports.durableObject({ storage: "sqlite" }),
    },
    observability: {
      enabled: true,
      traces: { enabled: true },
    },
  },
});
