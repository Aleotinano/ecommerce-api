import { describe, it, expect, afterEach, vi } from "vitest";

// `DEFAULTS` se arma al cargar config.js: cada caso pisa la env y reimporta.
async function returnOptions(storeAppUrl, token) {
  vi.stubEnv("STORE_APP_URL", storeAppUrl);
  vi.resetModules();
  const { getReturnOptions } = await import("../modules/payments/lib/checkout-options.js");
  return getReturnOptions(token);
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("vuelta del comprador desde Mercado Pago", () => {
  it("las tres salidas van al seguimiento del pedido y la aprobada vuelve sola", async () => {
    const url = "https://tienda.test/pedido/abc123";

    expect(await returnOptions("https://tienda.test/", "abc123")).toEqual({
      back_urls: { success: url, failure: url, pending: url },
      auto_return: "approved",
    });
  });

  it("sin https no pide la vuelta automática, que haría rechazar la preferencia", async () => {
    const options = await returnOptions("http://localhost:3000", "abc123");

    expect(options.back_urls.success).toBe("http://localhost:3000/pedido/abc123");
    expect(options).not.toHaveProperty("auto_return");
  });
});
