import { describe, it, expect, afterEach, vi } from "vitest";

// `DEFAULTS` se arma al cargar config.js, así que cada caso pisa la env y vuelve a
// importar el middleware desde cero (mismo patrón que production-mode.test.js).
async function loadGate(env) {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  vi.resetModules();
  const { requireOpenSignup } = await import("../modules/auth/signup.middleware.js");
  return requireOpenSignup;
}

function run(middleware) {
  let passed;
  middleware({}, {}, (err) => {
    passed = err ?? null;
  });
  return passed;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("registro de tiendas por formulario", () => {
  it("en producción sin SMTP está cerrado", async () => {
    const gate = await loadGate({ NODE_ENV: "production", TRUST_PROXY: "1", SMTP_HOST: undefined, SMTP_PORT: undefined, ALLOW_SIGNUP: undefined });

    const err = run(gate);

    expect(err).toMatchObject({ code: "SIGNUP_CLOSED", statusCode: 404 });
  });

  it("en producción, configurar el SMTP solo no lo abre", async () => {
    const gate = await loadGate({ NODE_ENV: "production", TRUST_PROXY: "1", SMTP_HOST: "smtp.test", SMTP_PORT: "587", ALLOW_SIGNUP: undefined });

    expect(run(gate)).toMatchObject({ code: "SIGNUP_CLOSED", statusCode: 404 });
  });

  it("en producción, ALLOW_SIGNUP sin SMTP sigue cerrado (el alta se auto-verificaría)", async () => {
    const gate = await loadGate({ NODE_ENV: "production", TRUST_PROXY: "1", SMTP_HOST: undefined, SMTP_PORT: undefined, ALLOW_SIGNUP: "true" });

    expect(run(gate)).toMatchObject({ code: "SIGNUP_CLOSED", statusCode: 404 });
  });

  it("en producción con ALLOW_SIGNUP y SMTP se abre", async () => {
    const gate = await loadGate({ NODE_ENV: "production", TRUST_PROXY: "1", SMTP_HOST: "smtp.test", SMTP_PORT: "587", ALLOW_SIGNUP: "true" });

    expect(run(gate)).toBeNull();
  });

  it("fuera de producción queda abierto aunque no haya SMTP", async () => {
    const gate = await loadGate({ NODE_ENV: "test", SMTP_HOST: undefined, SMTP_PORT: undefined });

    expect(run(gate)).toBeNull();
  });
});
