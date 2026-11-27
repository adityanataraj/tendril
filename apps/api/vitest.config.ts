import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Integration tests share one Postgres database, so run files one at a time.
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      QUEUE_MODE: "inline",
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://tendril:tendril@localhost:5432/tendril_test",
      SECRET_KEY: "test-secret-key-test-secret-key",
      APP_URL: "http://localhost:3000",
      ALLOW_PRIVATE_WEBHOOKS: "true",
    },
    globalSetup: ["./src/test/global-setup.ts"],
    testTimeout: 20_000,
  },
});
