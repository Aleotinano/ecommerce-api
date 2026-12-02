import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_SALE_UNIT,
  SALE_UNITS,
  SALE_UNIT_LABELS,
  SALE_UNIT_STEPS,
  formatQuantity,
  isContinuous,
  isValidQuantity,
  roundQuantity,
  saleUnitLabel,
  saleUnitStep,
} from "../shared/domain/sale-unit.js";

describe("saleUnitLabel", () => {
  it("traduce el enum", () => {
    expect(saleUnitLabel("KG")).toBe("kg");
    expect(saleUnitLabel("PORTION")).toBe("porción");
  });

  // A propósito distinto de `shiftLabel`, que devuelve null: la columna es NOT NULL y
  // un producto que no declara nada se vende por unidad, así que "sin unidad" no es un
  // estado que un consumidor tenga que contemplar.
  it("cae a la unidad por defecto ante cualquier cosa rara", () => {
    expect(saleUnitLabel(null)).toBe(SALE_UNIT_LABELS[DEFAULT_SALE_UNIT]);
    expect(saleUnitLabel(undefined)).toBe("u.");
    expect(saleUnitLabel("GRAM")).toBe("u.");
  });
});

describe("saleUnitStep", () => {
  it("las que se cuentan van de a 1; las que se miden, de a fracción", () => {
    expect(saleUnitStep("UNIT")).toBe(1);
    expect(saleUnitStep("DOZEN")).toBe(1);
    expect(saleUnitStep("KG")).toBe(0.25);
    expect(saleUnitStep("METER")).toBe(0.1);
  });

  it("mismo fallback que el rótulo", () => {
    expect(saleUnitStep(null)).toBe(1);
  });
});

describe("isContinuous", () => {
  it("separa lo que se mide de lo que se cuenta", () => {
    expect(isContinuous("KG")).toBe(true);
    expect(isContinuous("LITER")).toBe(true);
    expect(isContinuous("UNIT")).toBe(false);
    expect(isContinuous("DOZEN")).toBe(false);
  });
});

describe("isValidQuantity", () => {
  it("una unidad que se cuenta exige entero", () => {
    expect(isValidQuantity(2, "UNIT")).toBe(true);
    expect(isValidQuantity(2.5, "UNIT")).toBe(false);
  });

  it("una unidad que se mide acepta hasta el gramo", () => {
    expect(isValidQuantity(1.5, "KG")).toBe(true);
    expect(isValidQuantity(0.125, "KG")).toBe(true);
    expect(isValidQuantity(1.3745, "KG")).toBe(false);
  });

  // El paso es una pista de UI: una venta de mostrador salida de una balanza no cae en
  // ningún múltiplo redondo y tiene que entrar igual.
  it("NO exige que la cantidad sea múltiplo del paso", () => {
    expect(saleUnitStep("KG")).toBe(0.25);
    expect(isValidQuantity(1.37, "KG")).toBe(true);
  });

  it("rechaza cero, negativos y basura", () => {
    expect(isValidQuantity(0, "KG")).toBe(false);
    expect(isValidQuantity(-1, "KG")).toBe(false);
    expect(isValidQuantity(NaN, "KG")).toBe(false);
  });
});

describe("roundQuantity", () => {
  it("corta el arrastre de Float al gramo", () => {
    expect(roundQuantity(0.1 + 0.2)).toBe(0.3);
    expect(roundQuantity(1.0005)).toBe(1.001);
  });
});

describe("formatQuantity", () => {
  it("pega la cantidad a su unidad, con coma decimal", () => {
    expect(formatQuantity(1.5, "KG")).toBe("1,5 kg");
    expect(formatQuantity(0.25, "KG")).toBe("0,25 kg");
    expect(formatQuantity(2, "UNIT")).toBe("2 u.");
  });
});

// Mismo criterio que el test de SHIFT_LABELS: si mañana se agrega una unidad al enum y
// nadie le pone rótulo o paso, el carrito imprimiría "3 u." y sumaría de a 1 para algo
// que se vende por metro. Que falle acá.
describe("los mapas cubren todo el enum de Prisma", () => {
  it("mismos valores que SaleUnit en schema.prisma", () => {
    const schema = readFileSync(
      fileURLToPath(new URL("../prisma/schema.prisma", import.meta.url)),
      "utf8"
    );

    const block = schema.match(/enum SaleUnit \{([^}]*)\}/);
    expect(block, "no encontré el enum SaleUnit").toBeTruthy();

    const values = block[1]
      // `split("//")` y no un regex con `$`: el archivo tiene CRLF.
      .split("\n")
      .map((line) => line.split("//")[0].trim())
      .filter(Boolean);

    expect(values.sort()).toEqual(Object.keys(SALE_UNIT_LABELS).sort());
    expect(values.sort()).toEqual(Object.keys(SALE_UNIT_STEPS).sort());
    expect(values.sort()).toEqual([...SALE_UNITS].sort());
  });
});
