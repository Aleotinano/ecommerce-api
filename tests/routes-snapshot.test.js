import { describe, it, expect, beforeAll, vi } from "vitest";
import express from "express";

// La API REST no puede cambiar por mover archivos: este snapshot fija cada
// MÉTODO + ruta completa + la cadena de middlewares por nombre. Si una
// reorganización cambia una URL, un guard o su orden, falla acá.
//
// Express 5 no guarda el path de montaje en la capa, así que se lo anota al pasar
// por `Router.prototype.use` (por ahí pasa también `app.use`).
let routes;

// Un middleware montado con path solo cuenta para las rutas que caen debajo de él.
function appliesTo(fullPath, mountPath) {
  return mountPath === "" || fullPath === mountPath || fullPath.startsWith(`${mountPath}/`);
}

function walk(stack, prefix, inherited, out) {
  const chain = [...inherited];
  for (const layer of stack) {
    if (layer.route) {
      const fullPath = `${prefix}${layer.route.path}`;
      const methods = Object.keys(layer.route.methods).filter((m) => layer.route.methods[m]);
      const before = chain.filter((m) => appliesTo(fullPath, m.path)).map((m) => m.name);
      const handlers = layer.route.stack.map((s) => s.name || "<anon>");
      for (const method of methods) {
        out.push(`${method.toUpperCase()} ${fullPath} :: ${[...before, ...handlers].join(" > ")}`);
      }
    } else if (layer.handle?.stack) {
      const mountPath = prefix + (layer.__mountPath ?? "");
      walk(layer.handle.stack, mountPath, chain.filter((m) => appliesTo(mountPath, m.path)), out);
    } else {
      chain.push({ name: layer.name || "<anon>", path: prefix + (layer.__mountPath ?? "") });
    }
  }
  return out;
}

beforeAll(async () => {
  const proto = express.Router.prototype;
  const originalUse = proto.use;
  proto.use = function patchedUse(...args) {
    const before = this.stack.length;
    const result = originalUse.apply(this, args);
    const path = typeof args[0] === "string" ? args[0] : "/";
    for (const layer of this.stack.slice(before)) layer.__mountPath = path === "/" ? "" : path;
    return result;
  };

  vi.resetModules();
  const { app } = await import("../app.js");
  proto.use = originalUse;

  routes = walk(app.router.stack, "", [], []);
});

describe("superficie de la API REST", () => {
  it("no cambia al reorganizar el código", () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(routes.join("\n")).toMatchSnapshot();
  });
});
