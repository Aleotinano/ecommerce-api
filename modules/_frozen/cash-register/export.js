import ExcelJS from "exceljs";

import { roundMoney } from "../../../shared/domain/price.js";
import {
  MONEY_FORMAT,
  DATETIME_FORMAT,
  addField,
  formatDay,
  isoDay,
  styleHeader,
  toWallClock,
} from "../../../shared/utils/xlsx.js";
import { signedAmount, summarizeMovements } from "./math.js";
import { shiftLabel } from "./shifts.js";

/** Turno de caja a `.xlsx`. No toca la base: recibe el turno cargado y la
 * aritmética viene toda de `math.js`, para que el Excel no pueda desdecir la API. */

const TYPE_LABELS = {
  ORDER_DEPOSIT: "Seña de orden",
  ORDER_PAYMENT: "Cobro de orden",
  ORDER_REFUND: "Devolución",
  INCOME: "Ingreso",
  EXPENSE: "Egreso",
};

const CHANNEL_LABELS = {
  CASH: "Efectivo",
  TRANSFER: "Transferencia",
  GATEWAY: "MercadoPago",
};

const DAY_NAMES = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];

/**
 * Cómo se llama un turno: por su franja y cuándo se abrió — "Turno vespertino —
 * jue 4/9, 18:34", que es como lo nombra la gente. El `id` no sirve de nombre (es un
 * autoincrement global de la tabla, así que el primer turno de un local puede salir
 * "#487") y va aparte, en la fila de referencia, solo para soporte.
 *
 * Los turnos anteriores a la columna `shift` caen a la fecha y la hora solas.
 */
function sessionTitle(session) {
  const abierta = toWallClock(session.openedAt);
  const pad = (n) => String(n).padStart(2, "0");

  const cuando =
    `${DAY_NAMES[abierta.getUTCDay()]} ${abierta.getUTCDate()}/${abierta.getUTCMonth() + 1}, ` +
    `${pad(abierta.getUTCHours())}:${pad(abierta.getUTCMinutes())}`;

  const franja = shiftLabel(session.shift);

  return franja ? `Turno ${franja} — ${cuando}` : `Turno del ${cuando}`;
}

/**
 * @param {object} p
 * @param {object} p.session      turno con `movements` (y su `category`), `totals` y `summary`
 * @param {string} [p.storeName]  para encabezar la planilla
 * @param {string} [p.currency]
 * @param {Map<number,string>} [p.userNames] id → nombre, para no imprimir ids sueltos
 */
async function buildSessionWorkbook({
  session,
  storeName = null,
  currency = "ARS",
  userNames = new Map(),
}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = storeName ?? "Caja";
  workbook.created = new Date();

  const quien = (id) => (id == null ? "—" : userNames.get(id) ?? `usuario #${id}`);
  const abierto = session.status === "OPEN";

  // ── Hoja 1: el turno y su arqueo ─────────────────────────────────────────
  const turno = workbook.addWorksheet("Turno");
  turno.columns = [{ width: 26 }, { width: 30 }];

  const titulo = turno.addRow([storeName ? `Caja — ${storeName}` : "Caja"]);
  titulo.font = { bold: true, size: 14 };
  turno.addRow([sessionTitle(session), abierto ? "ABIERTO" : "CERRADO"]);
  turno.addRow(["Referencia", `#${session.id}`]);
  turno.addRow([]);

  addField(turno, "Abrió", quien(session.openedById));
  addField(turno, "Fecha de apertura", session.openedAt, { date: true });
  addField(turno, `Efectivo de apertura (${currency})`, session.openingAmount, { money: true });
  addField(turno, "Nota de apertura", session.openingNote);
  turno.addRow([]);

  // ── Cuánto se movió ──────────────────────────────────────────────────────
  // Va en su propio bloque, separado del arqueo por una fila en blanco, porque son
  // preguntas distintas que NO se suman entre sí: esto es la actividad del turno (sin
  // el fondo de apertura) y lo de abajo es el conteo del cajón.
  addField(turno, `Movido en efectivo (${currency})`, session.totals?.cashNet, { money: true });
  addField(turno, `Movido por transferencia (${currency})`, session.totals?.transferTotal, {
    money: true,
  });
  const movido = addField(turno, `Movido en total (${currency})`, session.totals?.movedTotal, {
    money: true,
  });
  movido.getCell(2).font = { bold: true };
  turno.addRow([]);

  // ── El arqueo, que es solo del cajón ─────────────────────────────────────
  if (abierto) {
    // Un turno abierto no tiene arqueo: tiene un esperado, que todavía se mueve.
    addField(turno, "Cierre", "el turno sigue abierto");
    addField(turno, `Efectivo esperado (${currency})`, session.totals?.expectedCashAmount, {
      money: true,
    });
  } else {
    addField(turno, "Cerró", quien(session.closedById));
    addField(turno, "Fecha de cierre", session.closedAt, { date: true });
    addField(turno, `Efectivo esperado (${currency})`, session.expectedCashAmount, { money: true });
    addField(turno, `Efectivo contado (${currency})`, session.countedCashAmount, { money: true });

    const dif = addField(turno, `Diferencia (${currency})`, session.cashDifference, { money: true });
    // Es el número por el que se mira esta planilla.
    dif.getCell(2).font = {
      bold: true,
      color: { argb: (session.cashDifference ?? 0) < 0 ? "FFC00000" : "FF006100" },
    };

    // Se saltea en turnos anteriores a estas columnas: un 0 diría "no se retiró nada".
    if (session.pettyCashAmount != null) {
      addField(turno, `Caja grande — retirado (${currency})`, session.withdrawnCashAmount ?? 0, {
        money: true,
      });
      addField(
        turno,
        `Caja chica — queda para el turno siguiente (${currency})`,
        session.pettyCashAmount,
        { money: true }
      );
    }

    addField(turno, "Nota de cierre", session.closingNote);
  }

  turno.addRow([]);
  addField(turno, "Movimientos", session.movements?.length ?? 0);
  addField(turno, "Exportado", new Date(), { date: true });

  // ── Hoja 2: el detalle ───────────────────────────────────────────────────
  const detalle = workbook.addWorksheet("Movimientos");
  detalle.columns = [
    { header: "Fecha", key: "fecha", width: 18 },
    { header: "Tipo", key: "tipo", width: 18 },
    { header: "Etiqueta", key: "etiqueta", width: 20 },
    { header: "Destinatario", key: "payee", width: 22 },
    { header: "Vía", key: "via", width: 15 },
    { header: `Monto (${currency})`, key: "monto", width: 16 },
    { header: "Orden", key: "orden", width: 10 },
    { header: "Nota", key: "nota", width: 34 },
    { header: "Registró", key: "quien", width: 20 },
  ];
  styleHeader(detalle.getRow(1));

  for (const movement of session.movements ?? []) {
    const row = detalle.addRow({
      fecha: toWallClock(movement.createdAt),
      tipo: TYPE_LABELS[movement.type] ?? movement.type,
      // Los movimientos de orden no llevan etiqueta: se explican por su tipo.
      etiqueta: movement.category?.label ?? "—",
      payee: movement.payee ?? "—",
      via: CHANNEL_LABELS[movement.channel] ?? movement.channel,
      // Con signo: el monto guardado es siempre positivo y el signo lo da el tipo.
      monto: signedAmount(movement),
      orden: movement.orderId ?? "—",
      nota: movement.note ?? "—",
      quien: quien(movement.createdById),
    });

    row.getCell("fecha").numFmt = DATETIME_FORMAT;
    row.getCell("monto").numFmt = MONEY_FORMAT;
  }

  detalle.autoFilter = { from: "A1", to: "I1" };
  detalle.views = [{ state: "frozen", ySplit: 1 }];

  // ── Hoja 3: en qué se fue la plata ───────────────────────────────────────
  const resumen = workbook.addWorksheet("Resumen");
  resumen.columns = [{ width: 26 }, { width: 16 }, { width: 12 }];

  const porEtiqueta = resumen.addRow(["Por etiqueta", `Total (${currency})`, "Movimientos"]);
  styleHeader(porEtiqueta);

  const etiquetas = Object.values(session.summary?.byCategory ?? {}).sort(
    (a, b) => a.total - b.total
  );

  if (etiquetas.length === 0) {
    resumen.addRow(["Sin movimientos etiquetados", 0, 0]).getCell(2).numFmt = MONEY_FORMAT;
  }

  for (const bucket of etiquetas) {
    const row = resumen.addRow([bucket.label ?? `#${bucket.categoryId}`, bucket.total, bucket.count]);
    row.getCell(2).numFmt = MONEY_FORMAT;
  }

  resumen.addRow([]);

  const porTipo = resumen.addRow(["Por tipo", `Total (${currency})`, ""]);
  styleHeader(porTipo);

  for (const [type, total] of Object.entries(session.summary?.byType ?? {})) {
    const row = resumen.addRow([TYPE_LABELS[type] ?? type, total, ""]);
    row.getCell(2).numFmt = MONEY_FORMAT;
  }

  resumen.addRow([]);

  const efectivo = Object.entries(session.summary?.byType ?? {}).length > 0;
  if (efectivo) {
    // Recordatorio impreso, porque es la pregunta que siempre aparece leyendo un
    // arqueo: las transferencias no están en el cajón.
    const nota = resumen.addRow(["Solo el efectivo entra al arqueo; las transferencias se informan aparte."]);
    nota.font = { italic: true, size: 9 };
  }

  return workbook;
}

/** El workbook como buffer, listo para escribir en la respuesta HTTP. */
export async function buildSessionXlsx(params) {
  const workbook = await buildSessionWorkbook(params);
  return workbook.xlsx.writeBuffer();
}

/**
 * La planilla del PERÍODO: todos los turnos de un rango, con el detalle completo.
 * Un turno cuenta ENTERO en el día que se abrió (mismo criterio que el dashboard).
 *
 * @param {object} p
 * @param {Array}  p.sessions turnos del rango, con `movements` (y su `category`)
 * @param {{from: Date|null, to: Date|null}} p.range
 */
async function buildPeriodWorkbook({
  sessions = [],
  range = {},
  storeName = null,
  currency = "ARS",
  userNames = new Map(),
}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = storeName ?? "Caja";
  workbook.created = new Date();

  const quien = (id) => (id == null ? "—" : userNames.get(id) ?? `usuario #${id}`);
  const movements = sessions.flatMap((session) => session.movements ?? []);
  const resumen = summarizeMovements(movements);

  // ── Hoja 1: un renglón por turno ─────────────────────────────────────────
  const turnos = workbook.addWorksheet("Turnos");
  turnos.columns = [
    { header: "Turno", key: "turno", width: 13 },
    // El id va como referencia, no como nombre: es un autoincrement global de la
    // tabla, así que el primer turno de un local puede salir "#487".
    { header: "Ref.", key: "id", width: 7 },
    { header: "Apertura", key: "abierto", width: 18 },
    { header: "Cierre", key: "cerrado", width: 18 },
    { header: "Abrió", key: "abrio", width: 18 },
    { header: "Cerró", key: "cerro", width: 18 },
    { header: `Inicial (${currency})`, key: "inicial", width: 14 },
    { header: `Esperado (${currency})`, key: "esperado", width: 14 },
    { header: `Contado (${currency})`, key: "contado", width: 14 },
    { header: `Diferencia (${currency})`, key: "diferencia", width: 14 },
    // Qué se llevaron y qué quedó. Van pegadas al efectivo —y no al final— porque se
    // leen con lo contado: contado = retirado + caja chica.
    { header: `Retirado (${currency})`, key: "retirado", width: 14 },
    { header: `Caja chica (${currency})`, key: "cajaChica", width: 14 },
    // El neto que entró por transferencia: un flujo, no un saldo arqueado.
    { header: `Movido por transf. (${currency})`, key: "transferido", width: 17 },
    { header: "Movimientos", key: "movs", width: 12 },
  ];
  styleHeader(turnos.getRow(1));

  for (const session of sessions) {
    const row = turnos.addRow({
      // Los turnos anteriores a la columna `shift` no tienen nombre, y no se inventa.
      turno: shiftLabel(session.shift) ?? "—",
      id: session.id,
      abierto: toWallClock(session.openedAt),
      cerrado: session.closedAt ? toWallClock(session.closedAt) : "abierto",
      abrio: quien(session.openedById),
      cerro: quien(session.closedById),
      inicial: session.openingAmount,
      esperado: session.expectedCashAmount ?? "—",
      contado: session.countedCashAmount ?? "—",
      diferencia: session.cashDifference ?? "—",
      retirado: session.withdrawnCashAmount ?? "—",
      cajaChica: session.pettyCashAmount ?? "—",
      transferido: session.transferTotal ?? "—",
      movs: session.movements?.length ?? 0,
    });

    row.getCell("abierto").numFmt = DATETIME_FORMAT;
    if (session.closedAt) row.getCell("cerrado").numFmt = DATETIME_FORMAT;
    for (const key of [
      "inicial",
      "esperado",
      "contado",
      "diferencia",
      "retirado",
      "cajaChica",
      "transferido",
    ]) {
      if (typeof row.getCell(key).value === "number") row.getCell(key).numFmt = MONEY_FORMAT;
    }

    if ((session.cashDifference ?? 0) < 0) {
      row.getCell("diferencia").font = { color: { argb: "FFC00000" } };
    }
  }

  // Todo el ancho, no hasta la L: el filtro venía tapando las columnas del final (con
  // las del banco ya se quedaba corto, y ahora hay dos más).
  turnos.autoFilter = { from: "A1", to: `${String.fromCharCode(64 + turnos.columns.length)}1` };
  turnos.views = [{ state: "frozen", ySplit: 1 }];

  // ── Hoja 2: todos los movimientos del período ───────────────────────────
  const detalle = workbook.addWorksheet("Movimientos");
  detalle.columns = [
    { header: "Fecha", key: "fecha", width: 18 },
    { header: "Turno", key: "turno", width: 9 },
    { header: "Tipo", key: "tipo", width: 18 },
    { header: "Etiqueta", key: "etiqueta", width: 20 },
    { header: "Destinatario", key: "payee", width: 22 },
    { header: "Vía", key: "via", width: 15 },
    { header: `Monto (${currency})`, key: "monto", width: 16 },
    { header: "Orden", key: "orden", width: 10 },
    { header: "Nota", key: "nota", width: 34 },
    { header: "Registró", key: "quien", width: 20 },
  ];
  styleHeader(detalle.getRow(1));

  for (const movement of movements) {
    const row = detalle.addRow({
      fecha: toWallClock(movement.createdAt),
      turno: movement.sessionId,
      tipo: TYPE_LABELS[movement.type] ?? movement.type,
      etiqueta: movement.category?.label ?? "—",
      payee: movement.payee ?? "—",
      via: CHANNEL_LABELS[movement.channel] ?? movement.channel,
      monto: signedAmount(movement),
      orden: movement.orderId ?? "—",
      nota: movement.note ?? "—",
      quien: quien(movement.createdById),
    });

    row.getCell("fecha").numFmt = DATETIME_FORMAT;
    row.getCell("monto").numFmt = MONEY_FORMAT;
  }

  detalle.autoFilter = { from: "A1", to: "J1" };
  detalle.views = [{ state: "frozen", ySplit: 1 }];

  // ── Hoja 3: los totales del período ──────────────────────────────────────
  const totales = workbook.addWorksheet("Resumen");
  totales.columns = [{ width: 28 }, { width: 16 }, { width: 12 }];

  const titulo = totales.addRow([storeName ? `Caja — ${storeName}` : "Caja"]);
  titulo.font = { bold: true, size: 14 };
  // El rango se imprime como TEXTO dd/mm/aaaa y no como fecha: es el día que pidió
  // quien filtró, no un instante, y pasarlo por `toWallClock` lo correría un día.
  addField(totales, "Desde", formatDay(range.from) ?? "sin límite");
  addField(totales, "Hasta", formatDay(range.to) ?? "sin límite");
  addField(totales, "Turnos", sessions.length);
  addField(totales, "Movimientos", movements.length);
  addField(totales, "Exportado", new Date(), { date: true });
  totales.addRow([]);

  const porEtiqueta = totales.addRow(["Por etiqueta", `Total (${currency})`, "Movimientos"]);
  styleHeader(porEtiqueta);

  // Ahora que los cobros de órdenes también llevan etiqueta, este eje cubre todo:
  // de mayor egreso a mayor ingreso.
  const buckets = Object.values(resumen.byCategory).sort((a, b) => a.total - b.total);

  for (const bucket of buckets) {
    const row = totales.addRow([bucket.label ?? `#${bucket.categoryId}`, bucket.total, bucket.count]);
    row.getCell(2).numFmt = MONEY_FORMAT;
  }

  totales.addRow([]);
  const neto = totales.addRow([
    "Neto del período",
    roundMoney(resumen.cashNet + resumen.transferTotal),
    "",
  ]);
  neto.font = { bold: true };
  neto.getCell(2).numFmt = MONEY_FORMAT;

  addField(totales, `Neto en efectivo (${currency})`, resumen.cashNet, { money: true });
  addField(totales, `Neto por transferencia (${currency})`, resumen.transferTotal, {
    money: true,
  });

  const nota = totales.addRow([
    "Solo el efectivo entra al arqueo de cada turno; las transferencias se informan aparte.",
  ]);
  nota.font = { italic: true, size: 9 };

  return workbook;
}

/** La planilla del período como buffer. */
export async function buildPeriodXlsx(params) {
  const workbook = await buildPeriodWorkbook(params);
  return workbook.xlsx.writeBuffer();
}

/** `caja-2026-07-01_2026-07-31.xlsx`, o con "todo" cuando el rango es abierto. */
export function periodFileName({ from, to }) {
  const parte = (value) => (value ? isoDay(value) : "todo");
  return `caja-${parte(from)}_${parte(to)}.xlsx`;
}

/** `caja-turno-7-2026-07-29.xlsx` */
export function sessionFileName(session) {
  return `caja-turno-${session.id}-${isoDay(session.closedAt ?? session.openedAt)}.xlsx`;
}
