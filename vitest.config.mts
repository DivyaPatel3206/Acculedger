import { defineConfig } from "vitest/config";
import path from "node:path";
import "dotenv/config";

const T = process.env.TEST_DATABASE_URL;
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "server-only": path.resolve(__dirname, "src/lib/empty.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    globalSetup: ["./vitest.global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: T ?? "postgresql://x:y@localhost:5432/unused_test",
      APP_DATABASE_URL:
        process.env.TEST_APP_DATABASE_URL ?? "postgresql://x:y@localhost:5432/unused_test",
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret-123456",
      FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    },
  },
});
