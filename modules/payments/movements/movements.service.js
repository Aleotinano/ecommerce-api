/**
 * Fachada del dominio de movimientos de cuenta: `MovementModel`. La plata que
 * entra al alias de Mercado Pago del tenant, importada por polling (import.js),
 * y la bandeja donde una persona dice de qué orden es cada transferencia (link.js,
 * con las sugerencias de candidates.js).
 */
import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { importMovements } from "./use-cases/import.js";
import { linkMovement } from "./use-cases/link.js";
import { suggestCandidates } from "./use-cases/candidates.js";

// `raw` se queda afuera de la bandeja: es el pago entero de MP, pesa varias veces lo
// que pesa el resto de la fila y el panel no lo muestra.
const MOVEMENT_SELECT = {
  id: true,
  source: true,
  externalId: true,
  amount: true,
  receivedAt: true,
  payerName: true,
  payerDocument: true,
  description: true,
  status: true,
  orderId: true,
  orderPaymentId: true,
  linkedById: true,
  linkedAt: true,
  ignoredById: true,
  ignoredAt: true,
  ignoreNote: true,
  createdAt: true,
  order: { select: { id: true, contactName: true, total: true, status: true } },
};

async function findOrThrow({ tenantId, id }) {
  const movement = await prisma.accountMovement.findFirst({
    where: { id, tenantId },
    select: MOVEMENT_SELECT,
  });

  if (!movement) {
    throw createError("Movimiento no encontrado", "MOVEMENT_NOT_FOUND", 404);
  }
  return movement;
}

/**
 * Cambio de estado con el estado de partida en el `where`: dos clicks cruzados
 * (uno ignora mientras otro restaura) no pueden pisarse.
 */
async function transition({ tenantId, id, from, data, wrongStateMessage }) {
  const { count } = await prisma.accountMovement.updateMany({
    where: { id, tenantId, status: from },
    data,
  });

  if (count === 0) {
    const current = await findOrThrow({ tenantId, id });
    throw createError(wrongStateMessage, "MOVEMENT_WRONG_STATUS", 409, {
      status: current.status,
    });
  }

  return findOrThrow({ tenantId, id });
}

export const MovementModel = {
  async list({ tenantId, status, from, to, limit = 20, offset = 0 }) {
    const where = { tenantId };
    if (status) where.status = status;
    if (from || to) where.receivedAt = { ...(from && { gte: from }), ...(to && { lte: to }) };

    const [items, total] = await Promise.all([
      prisma.accountMovement.findMany({
        where,
        select: MOVEMENT_SELECT,
        orderBy: { receivedAt: "desc" },
        take: limit,
        skip: offset,
      }),
      prisma.accountMovement.count({ where }),
    ]);

    return { items, total, limit, offset };
  },

  /** El detalle trae los candidatos solo mientras haya algo que vincular. */
  async getById({ tenantId, id }) {
    const movement = await findOrThrow({ tenantId, id });
    const candidates =
      movement.status === "UNMATCHED"
        ? await suggestCandidates({ tenantId, movement })
        : [];

    return { ...movement, candidates };
  },

  link: linkMovement,

  ignore({ tenantId, id, actorId, note }) {
    return transition({
      tenantId,
      id,
      from: "UNMATCHED",
      data: { status: "IGNORED", ignoredById: actorId, ignoredAt: new Date(), ignoreNote: note ?? null },
      wrongStateMessage: "Solo se puede ignorar un movimiento que todavía no está vinculado",
    });
  },

  restore({ tenantId, id }) {
    return transition({
      tenantId,
      id,
      from: "IGNORED",
      data: { status: "UNMATCHED", ignoredById: null, ignoredAt: null, ignoreNote: null },
      wrongStateMessage: "Solo se puede restaurar un movimiento ignorado",
    });
  },

  sync({ tenantId }) {
    return importMovements({ tenantId });
  },
};
