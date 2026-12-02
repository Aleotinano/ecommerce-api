import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import prisma from "../shared/infra/prisma.js";
import { errorHandler } from "../shared/middleware/errorHandler.js";
import { seedTenants } from "./helpers.js";

// Dos requests simultáneos pasan los dos el chequeo previo del service y el
// segundo choca contra la base. Se usan errores reales de Prisma (no objetos
// armados a mano) para fijar la forma que tienen con el adapter de pg.
let acme;

beforeAll(async () => {
  ({ acme } = await seedTenants());
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function errorDe(promesa) {
  try {
    await promesa;
  } catch (error) {
    return error;
  }
  throw new Error("se esperaba un error de Prisma");
}

function responder(err) {
  const req = { log: { warn: vi.fn(), error: vi.fn() }, path: "/x" };
  const res = {};
  res.status = vi.fn(() => res);
  res.json = vi.fn(() => res);
  errorHandler(err, req, res, vi.fn());
  return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0], req };
}

describe("errores de Prisma que son del cliente", () => {
  it("un unique repetido (P2002) es 409, no 500", async () => {
    await prisma.categories.create({ data: { tenantId: acme.id, name: "Duplicada" } });
    const err = await errorDe(
      prisma.categories.create({ data: { tenantId: acme.id, name: "Duplicada" } })
    );

    const { status, body, req } = responder(err);

    expect(status).toBe(409);
    expect(body.error.code).toBe("ALREADY_EXISTS");
    expect(req.log.error).not.toHaveBeenCalled();
  });

  it("actualizar algo que ya no existe (P2025) es 404, no 500", async () => {
    const err = await errorDe(
      prisma.categories.update({ where: { id: 999999999 }, data: { name: "x" } })
    );

    const { status, body } = responder(err);

    expect(status).toBe(404);
    expect(body.error.code).toBe("NOT_FOUND");
  });

  it("cualquier otro error de la base sigue siendo 500", async () => {
    const err = await errorDe(prisma.$queryRawUnsafe("SELECT * FROM tabla_que_no_existe"));

    expect(responder(err).status).toBe(500);
  });
});
