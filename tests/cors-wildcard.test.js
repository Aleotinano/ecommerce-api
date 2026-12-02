import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import express from "express";
import request from "supertest";

import {
  compileOrigins,
  matchesOrigin,
  parseOriginPattern,
} from "../shared/utils/origin.js";
import { envSchema } from "../shared/schemas/env.schema.js";

// `ORIGINS` con coincidencia exacta obligaba a editar el `.env` y reiniciar el
// backend por cada tienda nueva, porque cada una es un subdominio distinto. El
// patrón `https://*.omise.com.ar` es lo que saca ese paso del alta de un cliente.
//
// Lo que se testea acá es sobre todo lo que el patrón NO abre: `ORIGINS` es la
// defensa de CSRF del panel desde que la cookie de sesión es `SameSite=None`, así
// que un wildcard de más no es una molestia, es acceso de escritura.
const PATTERN = "https://*.omise.com.ar";

describe("patrones de subdominio en ORIGINS", () => {
  describe("qué patrón se acepta al arrancar", () => {
    it("acepta un patrón que cuelga de un dominio propio", () => {
      expect(parseOriginPattern(PATTERN).pattern).toEqual({
        scheme: "https",
        suffix: "omise.com.ar",
        port: "",
      });
    });

    it("acepta dos labels cuando el primero no es un SLD genérico", () => {
      expect(parseOriginPattern("https://*.midominio.com").pattern).toBeTruthy();
    });

    // El error caro: no rompe nada visible y le da permiso de escritura sobre el
    // panel a cualquiera que registre un dominio bajo ese sufijo.
    it("rechaza un sufijo público", () => {
      for (const entry of ["https://*.com.ar", "https://*.co.uk"]) {
        expect(parseOriginPattern(entry).error).toMatch(/sufijo público/);
      }
    });

    it("rechaza el * fuera del primer label", () => {
      expect(parseOriginPattern("https://tienda.*.com.ar").error).toBeTruthy();
    });

    it("rechaza el * pegado al dominio, sin punto", () => {
      expect(parseOriginPattern("https://*omise.com.ar").error).toBeTruthy();
    });

    it("rechaza un sufijo de un solo label", () => {
      expect(parseOriginPattern("https://*.localhost").error).toBeTruthy();
    });

    it("rechaza un patrón sin esquema", () => {
      expect(parseOriginPattern("*.omise.com.ar").error).toBeTruthy();
    });
  });

  describe("qué origen matchea el patrón", () => {
    const compiled = compileOrigins(["https://app.omise.com.ar", PATTERN]);

    it("acepta la tienda de un tenant", () => {
      expect(matchesOrigin("https://mesa-dulce.omise.com.ar", compiled)).toBe(
        true
      );
    });

    it("sigue aceptando los orígenes exactos de la lista", () => {
      expect(matchesOrigin("https://app.omise.com.ar", compiled)).toBe(true);
    });

    it("compara el host sin distinguir mayúsculas", () => {
      expect(matchesOrigin("https://Mesa-Dulce.Omise.Com.AR", compiled)).toBe(
        true
      );
    });

    // Universal SSL gratis de Cloudflare cubre el apex y UN nivel, así que dos
    // niveles no llegan con TLS válido ni aunque el CORS los dejara pasar.
    it("rechaza dos niveles de subdominio", () => {
      expect(matchesOrigin("https://a.b.omise.com.ar", compiled)).toBe(false);
    });

    it("rechaza el apex, que no es una tienda", () => {
      expect(matchesOrigin("https://omise.com.ar", compiled)).toBe(false);
    });

    it("rechaza otro esquema", () => {
      expect(matchesOrigin("http://mesa-dulce.omise.com.ar", compiled)).toBe(
        false
      );
    });

    it("rechaza un puerto que el patrón no declara", () => {
      expect(matchesOrigin("https://mesa-dulce.omise.com.ar:8443", compiled)).toBe(
        false
      );
    });

    // Los dos disfraces clásicos: el sufijo pegado sin punto y el sufijo usado
    // como prefijo de otro dominio.
    it("rechaza un host que apenas termina parecido", () => {
      expect(matchesOrigin("https://malaomise.com.ar", compiled)).toBe(false);
    });

    it("rechaza el dominio propio como prefijo de otro", () => {
      expect(matchesOrigin("https://omise.com.ar.atacante.test", compiled)).toBe(
        false
      );
    });

    it("sin patrones en la lista se comporta como antes", () => {
      const soloExactos = compileOrigins(["https://app.omise.com.ar"]);

      expect(matchesOrigin("https://mesa-dulce.omise.com.ar", soloExactos)).toBe(
        false
      );
      expect(matchesOrigin("https://app.omise.com.ar", soloExactos)).toBe(true);
    });
  });

  // Descartar un patrón inválido en silencio deja el mismo síntoma que no haberlo
  // escrito, con el agravante de que el que lo escribió se cree cubierto.
  describe("validación al arrancar", () => {
    const base = {
      DATABASE_URL: "postgres://u:p@localhost:5432/db",
      SECRET_JWT_KEY: "x".repeat(32),
      BASE_URL: "https://api.omise.com.ar",
    };

    it("no arranca con un patrón que abre un sufijo público", () => {
      const res = envSchema.safeParse({ ...base, ORIGINS: "https://*.com.ar" });

      expect(res.success).toBe(false);
      expect(res.error.issues[0].path).toEqual(["ORIGINS"]);
      expect(res.error.issues[0].message).toMatch(/sufijo público/);
    });

    it("no arranca con un patrón mal escrito", () => {
      const res = envSchema.safeParse({
        ...base,
        ORIGINS: "https://app.omise.com.ar,https://*omise.com.ar",
      });

      expect(res.success).toBe(false);
    });

    it("arranca con un patrón válido", () => {
      const res = envSchema.safeParse({
        ...base,
        ORIGINS: `https://app.omise.com.ar,${PATTERN}`,
      });

      expect(res.success).toBe(true);
    });
  });
});

// El bypass de localhost no existe en producción, así que acá el patrón es lo
// único que puede dejar pasar una tienda. `isProd` y la lista se evalúan al
// cargar el módulo: el import va después de `vi.resetModules()`.
describe("el patrón en producción, sobre el middleware real", () => {
  let middleWare;

  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ORIGINS", `https://app.omise.com.ar,${PATTERN}`);
    vi.resetModules();

    ({ middleWare } = await import("../shared/middleware/cors.js"));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  const appCon = () => {
    const app = express();
    app.use(middleWare());
    app.get("/health", (req, res) => res.json({ status: "ok" }));
    // Misma forma de respuesta que shared/middleware/errorHandler.js, para afirmar sobre
    // el `code` sin arrastrar acá el logger real.
    app.use((err, _req, res, _next) =>
      res
        .status(err.statusCode || 500)
        .json({ error: { message: err.message, code: err.code } })
    );
    return app;
  };

  const get = (origin) =>
    request(appCon()).get("/health").set("Origin", origin);

  it("deja entrar una tienda que no está enumerada en ORIGINS", async () => {
    const res = await get("https://mesa-dulce.omise.com.ar");

    expect(res.status).toBe(200);
    expect(res.headers["access-control-allow-origin"]).toBe(
      "https://mesa-dulce.omise.com.ar"
    );
  });

  // El preflight es lo que en la práctica bloquea o habilita el panel y el
  // carrito, y es lo único que se puede verificar contra el server desplegado.
  it("contesta el preflight de esa tienda con credentials", async () => {
    const res = await request(appCon())
      .options("/health")
      .set("Origin", "https://punto-healthy.omise.com.ar")
      .set("Access-Control-Request-Method", "POST");

    expect(res.status).toBe(204);
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
  });

  it("rechaza un origen ajeno con 403", async () => {
    const res = await get("https://atacante.test");

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("CORS_ORIGIN_NOT_ALLOWED");
  });

  it("no abre localhost en producción", async () => {
    const res = await get("http://mesa-dulce.localhost:3000");

    expect(res.status).toBe(403);
  });
});
