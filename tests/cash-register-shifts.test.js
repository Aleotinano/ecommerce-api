import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  CASH_SHIFTS,
  DEFAULT_SHIFT_STARTS,
  SHIFT_LABELS,
  parseShiftStarts,
  shiftAt,
  shiftLabel,
  toMinutes,
} from "../modules/_frozen/cash-register/shifts.js";

// El módulo es puro: no toca DB, así que este archivo corre sin base.

/** Un `Date` de hoy a la hora local pedida — `shiftAt` mira la hora del server. */
const alas = (hh, mm = 0) => {
  const date = new Date();
  date.setHours(hh, mm, 0, 0);
  return date;
};

describe("toMinutes", () => {
  it("convierte HH:MM a minutos del día", () => {
    expect(toMinutes("00:00")).toBe(0);
    expect(toMinutes("13:30")).toBe(810);
    expect(toMinutes("23:59")).toBe(1439);
  });

  it("null en cualquier cosa que no sea HH:MM de 24 h", () => {
    for (const value of ["24:00", "13:60", "9:30", "banana", "", null, undefined, 13]) {
      expect(toMinutes(value), String(value)).toBeNull();
    }
  });
});

describe("parseShiftStarts", () => {
  it("acepta el horario propio del tenant", () => {
    const propio = { morning: "07:00", afternoon: "12:00", night: "19:00" };
    expect(parseShiftStarts(propio)).toEqual(propio);
  });

  it("cae a los defaults sin config", () => {
    expect(parseShiftStarts(null)).toEqual(DEFAULT_SHIFT_STARTS);
    expect(parseShiftStarts(undefined)).toEqual(DEFAULT_SHIFT_STARTS);
  });

  // Esto decide un rótulo: ante un dato roto tiene que caer parado, no tumbar la
  // pantalla de caja. Lo que rechaza un dato mal formado es Zod, al escribir.
  it("cae a los defaults ante cualquier cosa rara, sin lanzar", () => {
    for (const raw of [
      "07:00",
      [],
      42,
      { morning: "07:00" },
      { morning: "07:00", afternoon: "12:00", night: "25:00" },
      { morning: "07:00", afternoon: "banana", night: "19:00" },
    ]) {
      expect(parseShiftStarts(raw), JSON.stringify(raw)).toEqual(DEFAULT_SHIFT_STARTS);
    }
  });

  it("dos turnos a la misma hora no se aceptan: en cuál estamos sería ambiguo", () => {
    expect(
      parseShiftStarts({ morning: "08:00", afternoon: "08:00", night: "20:00" })
    ).toEqual(DEFAULT_SHIFT_STARTS);
  });
});

describe("shiftAt", () => {
  it("con los defaults, cada franja en su hora", () => {
    expect(shiftAt(alas(9))).toBe("MORNING");
    expect(shiftAt(alas(15))).toBe("AFTERNOON");
    expect(shiftAt(alas(21))).toBe("NIGHT");
  });

  it("el borde exacto ya es del turno que arranca", () => {
    expect(shiftAt(alas(6, 0))).toBe("MORNING");
    expect(shiftAt(alas(13, 0))).toBe("AFTERNOON");
    expect(shiftAt(alas(20, 0))).toBe("NIGHT");
    // Y un minuto antes todavía es el anterior.
    expect(shiftAt(alas(12, 59))).toBe("MORNING");
    expect(shiftAt(alas(19, 59))).toBe("AFTERNOON");
  });

  it("la madrugada sigue siendo del nocturno que arrancó ayer", () => {
    // El caso que hacía que el horario viejo necesitara tratar la medianoche como
    // caso especial: acá sale solo, porque la franja es "el último inicio que quedó
    // atrás" mirando en círculo.
    expect(shiftAt(alas(0, 30))).toBe("NIGHT");
    expect(shiftAt(alas(3))).toBe("NIGHT");
    expect(shiftAt(alas(5, 59))).toBe("NIGHT");
  });

  it("respeta el horario del tenant", () => {
    const propio = { morning: "05:00", afternoon: "11:00", night: "17:00" };

    expect(shiftAt(alas(9), propio)).toBe("MORNING");
    expect(shiftAt(alas(12), propio)).toBe("AFTERNOON");
    expect(shiftAt(alas(18), propio)).toBe("NIGHT");
    // Con este horario las 4 de la tarde ya NO son vespertino en el default.
    expect(shiftAt(alas(16), propio)).toBe("AFTERNOON");
  });

  it("un horario roto no rompe: rotula con los defaults", () => {
    expect(shiftAt(alas(9), { morning: "banana" })).toBe("MORNING");
  });
});

describe("shiftLabel", () => {
  it("traduce el enum", () => {
    expect(shiftLabel("AFTERNOON")).toBe("vespertino");
  });

  it("null en un turno sin franja (los anteriores a la columna)", () => {
    expect(shiftLabel(null)).toBeNull();
    expect(shiftLabel(undefined)).toBeNull();
  });
});

// Mismo criterio que el test de CASH_MOVEMENT_SIGN: si mañana se agrega un turno al
// enum y nadie le pone nombre, el Excel imprimiría un guion. Que falle acá.
describe("SHIFT_LABELS cubre todo el enum de Prisma", () => {
  it("mismos valores que CashShift en schema.prisma", () => {
    const schema = readFileSync(
      fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url)),
      "utf8"
    );

    const block = schema.match(/enum CashShift \{([^}]*)\}/);
    expect(block, "no encontré el enum CashShift").toBeTruthy();

    const values = block[1]
      // `split("//")` y no un regex con `$`: el archivo tiene CRLF.
      .split("\n")
      .map((line) => line.split("//")[0].trim())
      .filter(Boolean);

    expect(values.sort()).toEqual(Object.keys(SHIFT_LABELS).sort());
    expect(values.sort()).toEqual([...CASH_SHIFTS].sort());
  });
});
