import { defineConfig } from "vitest/config";
import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env.test", override: true });

export default defineConfig({
  test: {
    include: ["tests/**/*.test.js"],
    fileParallelism: false,
    pool: "forks",
    forks: { singleFork: true },
    testTimeout: 30000,
    hookTimeout: 60000,
    globalSetup: ["tests/global-setup.js"],
    env: {
      ...process.env,
      NODE_ENV: "test",
      // El mismo huso que fija el Dockerfile. Sin esto los tests de fechas pasan
      // solo en una máquina que ya esté en hora argentina.
      TZ: "America/Argentina/Buenos_Aires",
      // Caja y despacho están congelados en producción, pero la suite los sigue
      // cubriendo. Va acá y no en .env.test porque ese archivo no está versionado.
      // tests/frozen-modules.test.js lo apaga para probar el congelamiento.
      CASH_DELIVERY_MODULES: "true",
    },
  },
});
