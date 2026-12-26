import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "craft-and-critique",
    entrypoint: "virtual:solid-ssr-handler",
    compatibilityDate: "2026-12-20",
    compatibilityFlags: ["nodejs_compat"],
  },
});
