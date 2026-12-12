import { describe, it, expect, afterEach, vi } from "vitest";

// `DEFAULTS` se arma al cargar config.js: cada caso pisa la env y reimporta.
async function loadBuildVerifyUrl(env) {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  vi.resetModules();
  const { buildVerifyUrl } = await import("../modules/auth/users.service.js");
  return buildVerifyUrl;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("links de verificación de email", () => {
  const env = {
    APP_URL: "https://panel.test",
    STORE_APP_URL: "https://tienda.test",
  };

  it("el del admin abre /verify-email del panel", async () => {
    const buildVerifyUrl = await loadBuildVerifyUrl(env);

    expect(buildVerifyUrl("abc")).toBe("https://panel.test/verify-email?token=abc");
  });

  it("el del cliente abre /me/verify-email de la tienda", async () => {
    const buildVerifyUrl = await loadBuildVerifyUrl(env);

    expect(buildVerifyUrl("abc", { audience: "customer" })).toBe(
      "https://tienda.test/me/verify-email?token=abc"
    );
  });

  it("tolera la barra final en las URLs y escapa el token", async () => {
    const buildVerifyUrl = await loadBuildVerifyUrl({
      APP_URL: "https://panel.test/",
      STORE_APP_URL: "https://tienda.test/",
    });

    expect(buildVerifyUrl("a+b")).toBe("https://panel.test/verify-email?token=a%2Bb");
    expect(buildVerifyUrl("a+b", { audience: "customer" })).toBe(
      "https://tienda.test/me/verify-email?token=a%2Bb"
    );
  });
});
