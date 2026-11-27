import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "prisma/config";

// Prisma 7 no longer reads .env by itself. On a laptop the URL is in the root .env;
// in a container compose sets DATABASE_URL and there is no .env file.
const envFile = path.join(import.meta.dirname, "../../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    // `prisma db seed` runs the compiled seed, so the migrate container needs no TypeScript runner.
    seed: "node dist/seed.js",
  },
  datasource: {
    // Not Prisma's env() helper: that throws when the variable is unset, and
    // `prisma generate` runs during every build, where no database exists.
    url: process.env.DATABASE_URL ?? "",
  },
});
