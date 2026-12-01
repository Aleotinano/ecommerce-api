import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * El guard de shared/middleware/betaModules.js, sin levantar la app.
 *
 * Lee `DEFAULTS.BETA_MODULES`, que se resuelve al importar config.js, así que cada
 * caso mockea el módulo y reimporta el guard con la caché limpia. Es un unit test
 * a propósito: que esté BIEN MONTADO en app.js lo cubren las suites del propio
 * módulo (content-suggestions*.test.js, page-spec.test.js), que con el guard mal
 * puesto recibirían 404 en vez de ejercitar nada.
 */
async function loadGuard(betaModules) {
  vi.resetModules();
  vi.doMock("../config.js", () => ({ DEFAULTS: { BETA_MODULES: betaModules } }));
  const { requireBetaModules } = await import("../shared/middleware/betaModules.js");
  return requireBetaModules;
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.doUnmock("../config.js");
});

describe("requireBetaModules", () => {
  it("con los módulos apagados corta con 404 MODULE_DISABLED", async () => {
    const guard = await loadGuard(false);
    const next = vi.fn();

    guard({}, {}, next);

    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0][0];
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe("MODULE_DISABLED");
    // 404 y no 403: el módulo no existe en este deploy, no es falta de permisos.
    expect(err.statusCode).toBe(404);
  });

  it("con los módulos prendidos deja pasar", async () => {
    const guard = await loadGuard(true);
    const next = vi.fn();

    guard({}, {}, next);

    expect(next).toHaveBeenCalledWith();
  });

  it("no mira la sesión: corta aunque no haya usuario ni token", async () => {
    const guard = await loadGuard(false);
    const next = vi.fn();

    // Un request pelado. Si el guard dependiera del auth, esto explotaría en vez
    // de responder 404 — y ese orden es justamente lo que se quiere: la puerta se
    // cierra antes de preguntar quién toca.
    guard({ headers: {} }, {}, next);

    expect(next.mock.calls[0][0].code).toBe("MODULE_DISABLED");
  });
});
