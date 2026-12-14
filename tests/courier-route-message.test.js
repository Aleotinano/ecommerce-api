import { describe, it, expect } from "vitest";
import { buildCourierRouteLink } from "../modules/orders/lib/whatsapp-link.js";

const courier = { name: "Juan", phone: "5492644123456" };
const stops = [{ id: 1, contactName: "Ana", addressText: "Mitre 100", collect: 0 }];

describe("mensaje de la vuelta al repartidor", () => {
  it("con cuenta, termina con el link a Mis envíos", () => {
    const { message } = buildCourierRouteLink({
      courier,
      stops,
      config: { deliveriesUrl: "https://app.omise.com.ar/dashboard/mis-envios" },
    });
    expect(message.endsWith("Marcá las entregas acá: https://app.omise.com.ar/dashboard/mis-envios")).toBe(true);
  });

  it("sin cuenta, no lleva link", () => {
    const { message } = buildCourierRouteLink({ courier, stops, config: {} });
    expect(message).not.toContain("Marcá las entregas");
  });
});
