import { describe, it, expect } from "vitest";
import { extractStatuses } from "../modules/_beta/whatsapp/whatsapp.schema.js";

const payload = (value) => ({ entry: [{ changes: [{ value }] }] });

describe("extractStatuses", () => {
  it("trae el motivo cuando Meta no entrega un mensaje que había aceptado", () => {
    const statuses = [
      { id: "wamid.1", status: "delivered" },
      {
        id: "wamid.2",
        status: "failed",
        errors: [{ code: 131026, title: "Undeliverable", error_data: { details: "motivo" } }],
      },
    ];

    expect(extractStatuses(payload({ statuses }))).toEqual([
      { wamid: "wamid.1", status: "delivered", errors: [] },
      {
        wamid: "wamid.2",
        status: "failed",
        errors: [{ code: 131026, title: "Undeliverable", details: "motivo" }],
      },
    ]);
  });

  it("no rompe con un mensaje entrante ni con basura", () => {
    expect(extractStatuses(payload({ messages: [{ type: "text" }] }))).toEqual([]);
    expect(extractStatuses(null)).toEqual([]);
  });
});
