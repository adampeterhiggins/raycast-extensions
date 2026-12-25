import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // The real package only exists inside Raycast.
    alias: { "@raycast/api": fileURLToPath(new URL("./tests/ui/raycast.tsx", import.meta.url)) },
  },
  test: {
    include: ["tests/**/*.test.{ts,tsx}"],
    environment: "node",
    coverage: { include: ["src/lib/**"] },
    // So that the alias reaches the import inside it.
    server: { deps: { inline: ["@raycast/utils"] } },
  },
});
