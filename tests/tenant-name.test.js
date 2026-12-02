import { describe, it, expect } from "vitest";
import { tenantDisplayName } from "../modules/tenants/lib/tenant-name.js";

describe("nombre de la tienda en los mails", () => {
  it("usa el nombre que el admin editó en el panel", () => {
    expect(
      tenantDisplayName({ name: "Alta original", config: { storeName: "Nombre nuevo" } })
    ).toBe("Nombre nuevo");
  });

  it("cae al nombre del alta si la tienda no tiene config o storeName", () => {
    expect(tenantDisplayName({ name: "Alta original", config: null })).toBe("Alta original");
    expect(tenantDisplayName({ name: "Alta original", config: { storeName: "" } })).toBe(
      "Alta original"
    );
  });
});
