import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Lo mismo que corre el hook commit-msg: si esto pasa, git acepta el mensaje.
let dir;
let n = 0;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "checkit-"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function check(message) {
  const file = join(dir, `msg-${n++}`);
  writeFileSync(file, message);
  const r = spawnSync(process.execPath, ["scripts/checkit.js", "check", file], { encoding: "utf8" });
  return { ok: r.status === 0, err: r.stderr };
}

const TRAILERS = "Modules: orders, tests\nAPI: sin cambios\nCo-Authored-By: A <a@a.test>\n";

describe("checkit check", () => {
  it("acepta un mensaje completo, con comentarios de git incluidos", () => {
    const r = check(`fix(orders): algo que cambia\n\nPor qué.\n\nTask: AUDIT #15\n${TRAILERS}# comentario de git\n`);
    expect(r.ok).toBe(true);
  });

  it("acepta docs/test/build/ci/chore sin cuerpo", () => {
    for (const type of ["docs", "test", "build", "ci", "chore"]) {
      expect(check(`${type}: algo\n\n${TRAILERS}`).ok).toBe(true);
    }
  });

  it("deja pasar los mensajes que arma git", () => {
    expect(check("Merge branch 'feat/x'\n").ok).toBe(true);
    expect(check('Revert "fix: algo"\n').ok).toBe(true);
  });

  it("rechaza un tipo que no existe", () => {
    const r = check(`arreglo: algo\n\nPor qué.\n\n${TRAILERS}`);
    expect(r.ok).toBe(false);
    expect(r.err).toMatch(/<tipo>/);
  });

  it("exige Modules y API", () => {
    const sinModules = check("docs: algo\n\nAPI: sin cambios\n");
    expect(sinModules.ok).toBe(false);
    expect(sinModules.err).toMatch(/Falta el trailer Modules/);

    const sinApi = check("docs: algo\n\nModules: docs\n");
    expect(sinApi.ok).toBe(false);
    expect(sinApi.err).toMatch(/Falta el trailer API/);
  });

  it("rechaza trailers separados por una línea en blanco", () => {
    const r = check("docs: algo\n\nModules: docs\nAPI: sin cambios\n\nCo-Authored-By: A <a@a.test>\n");
    expect(r.ok).toBe(false);
    expect(r.err).toMatch(/no lo lee como trailer/);
  });

  it("no acepta ! con API: sin cambios", () => {
    const r = check(`feat(orders)!: algo\n\nPor qué.\n\n${TRAILERS}`);
    expect(r.ok).toBe(false);
    expect(r.err).toMatch(/rompe la API/);

    const bien = check("feat(orders)!: algo\n\nPor qué.\n\nModules: orders\nAPI: status ya no acepta REVIEWED\n");
    expect(bien.ok).toBe(true);
  });

  it("pide el porqué en feat/fix/refactor/perf", () => {
    const r = check(`feat(cart): algo\n\n${TRAILERS}`);
    expect(r.ok).toBe(false);
    expect(r.err).toMatch(/lleva cuerpo/);
  });

  it("rechaza título largo o con punto final", () => {
    const r = check(`docs: ${"x".repeat(100)}.\n\n${TRAILERS}`);
    expect(r.err).toMatch(/máximo 100/);
    expect(r.err).toMatch(/punto final/);
  });
});
