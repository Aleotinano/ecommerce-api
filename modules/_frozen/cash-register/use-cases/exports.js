import prisma from "../../../../shared/infra/prisma.js";
import { buildPeriodXlsx, buildSessionXlsx, periodFileName, sessionFileName } from "../export.js";
import { MOVEMENT_INCLUDE } from "../internal/constants.js";
import { resolveUserNames } from "../internal/names.js";
import { assertEnabled, dateRange } from "../internal/session.js";
import { getById } from "./session.js";

/**
 * El turno en Excel (arqueo, detalle y resumen). Reusa `getById`: hereda el flag,
 * el scoping por tenant y los mismos números que la API.
 *
 * @returns {Promise<{buffer: Buffer, filename: string}>}
 */
export async function exportSession({ tenantId, id }) {
  const session = await getById({ tenantId, id });

  const [config, userNames] = await Promise.all([
    prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { storeName: true, currency: true },
    }),
    resolveUserNames(session),
  ]);

  const buffer = await buildSessionXlsx({
    session,
    storeName: config?.storeName ?? null,
    currency: config?.currency ?? "ARS",
    userNames,
  });

  return { buffer, filename: sessionFileName(session) };
}

/**
 * La planilla del PERÍODO: todos los turnos del rango con el detalle completo.
 * Se toman por `openedAt` y ENTEROS (mismo criterio que el dashboard).
 */
export async function exportPeriod({ tenantId, from, to }) {
  await assertEnabled(tenantId);

  const range = dateRange(from, to);

  const sessions = await prisma.cashRegisterSession.findMany({
    where: { tenantId, ...(range && { openedAt: range }) },
    orderBy: { openedAt: "asc" },
    include: {
      movements: { ...MOVEMENT_INCLUDE, orderBy: { createdAt: "asc" } },
    },
  });

  const [config, userNames] = await Promise.all([
    prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { storeName: true, currency: true },
    }),
    resolveUserNames(sessions),
  ]);

  const buffer = await buildPeriodXlsx({
    sessions,
    range: { from: from ?? null, to: to ?? null },
    storeName: config?.storeName ?? null,
    currency: config?.currency ?? "ARS",
    userNames,
  });

  return { buffer, filename: periodFileName({ from, to }) };
}
