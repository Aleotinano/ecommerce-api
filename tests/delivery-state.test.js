import { describe, it, expect } from "vitest";
import {
  DELIVERY_ACTIONS,
  DELIVERY_STATES as S,
  assertDeliveryAction,
  assertRunCanDepart,
  canDeliveryAction,
  deliveryStateOf,
  publicDeliveryStatus,
} from "../modules/orders/lib/delivery-state.js";

const T = new Date("2026-09-27T14:00:00Z");

const salida = { id: 1, departedAt: T };
const porSalir = { id: 1, departedAt: null };

function orden(overrides = {}) {
  return {
    status: "READY",
    fulfillmentMethod: "DELIVERY",
    deliveryRunId: null,
    deliveryRun: null,
    attemptFailedAt: null,
    retryQueuedAt: null,
    deliveredAt: null,
    ...overrides,
  };
}

// Una orden en cada estado, armada como la dejaría el servicio.
const EN = {
  [S.PENDING]: orden(),
  [S.ASSIGNED]: orden({ deliveryRunId: 1, deliveryRun: porSalir }),
  [S.IN_TRANSIT]: orden({ deliveryRunId: 1, deliveryRun: salida }),
  [S.FAILED_ATTEMPT]: orden({ deliveryRunId: 1, deliveryRun: salida, attemptFailedAt: T }),
  [S.RETRY]: orden({
    deliveryRunId: 1,
    deliveryRun: salida,
    attemptFailedAt: T,
    retryQueuedAt: T,
  }),
  [S.DELIVERED]: orden({ deliveryRunId: 1, deliveryRun: salida, deliveredAt: T }),
  [S.SETTLED]: orden({
    status: "COMPLETED",
    deliveryRunId: 1,
    deliveryRun: salida,
    deliveredAt: T,
  }),
};

describe("deliveryStateOf", () => {
  it.each(Object.entries(EN))("deriva %s", (esperado, order) => {
    expect(deliveryStateOf(order)).toBe(esperado);
  });

  it("un retiro en local no se reparte", () => {
    expect(deliveryStateOf(orden({ fulfillmentMethod: "PICKUP" }))).toBeNull();
  });

  it("una cancelada deja de repartirse aunque estuviera en camino", () => {
    expect(deliveryStateOf({ ...EN[S.IN_TRANSIT], status: "CANCELLED" })).toBeNull();
  });

  it("una COMPLETED sin entrega sellada (de antes de las vueltas) cuenta como rendida", () => {
    expect(deliveryStateOf(orden({ status: "COMPLETED" }))).toBe(S.SETTLED);
  });

  it("entregada gana sobre un intento fallido previo", () => {
    expect(
      deliveryStateOf({ ...EN[S.FAILED_ATTEMPT], deliveredAt: T }),
    ).toBe(S.DELIVERED);
  });

  it("un intento fallido en una vuelta que no salió sigue siendo «por salir»", () => {
    expect(
      deliveryStateOf(orden({ deliveryRunId: 1, deliveryRun: porSalir, attemptFailedAt: T })),
    ).toBe(S.ASSIGNED);
  });

  it("la vuelta se puede pasar aparte", () => {
    const order = orden({ deliveryRunId: 1 });
    expect(deliveryStateOf(order, salida)).toBe(S.IN_TRANSIT);
    expect(deliveryStateOf(order, porSalir)).toBe(S.ASSIGNED);
  });

  it("sin la vuelta cargada falla en vez de adivinar si salió", () => {
    expect(() => deliveryStateOf(orden({ deliveryRunId: 1 }))).toThrow(
      expect.objectContaining({ code: "DELIVERY_RUN_NOT_LOADED" }),
    );
  });
});

describe("publicDeliveryStatus — lo que lee el storefront", () => {
  it.each([
    [S.PENDING, "PENDING"],
    // Asignado todavía NO es «en camino»: antes el cliente leía «Ya salió del
    // local» con solo tener cadete.
    [S.ASSIGNED, "PENDING"],
    [S.IN_TRANSIT, "EN_ROUTE"],
    [S.FAILED_ATTEMPT, "EN_ROUTE"],
    [S.RETRY, "EN_ROUTE"],
    [S.DELIVERED, "DELIVERED"],
    [S.SETTLED, "DELIVERED"],
    [null, null],
  ])("%s → %s", (state, publico) => {
    expect(publicDeliveryStatus(state)).toBe(publico);
  });
});

// La matriz entera: cada acción contra cada estado. Lo permitido devuelve el
// estado; lo prohibido, el 409 que corresponde.
const RECHAZOS = {
  assign: {
    [S.DELIVERED]: "ORDER_ALREADY_DELIVERED",
    [S.SETTLED]: "ORDER_ALREADY_SETTLED",
  },
  fail: {
    [S.PENDING]: "ORDER_NOT_ASSIGNED",
    [S.ASSIGNED]: "ORDER_NOT_DEPARTED",
    [S.FAILED_ATTEMPT]: "DELIVERY_ALREADY_FAILED",
    [S.DELIVERED]: "ORDER_ALREADY_DELIVERED",
    [S.SETTLED]: "ORDER_ALREADY_SETTLED",
  },
  retry: {
    [S.PENDING]: "DELIVERY_NOT_FAILED",
    [S.ASSIGNED]: "DELIVERY_NOT_FAILED",
    [S.IN_TRANSIT]: "DELIVERY_NOT_FAILED",
    [S.RETRY]: "DELIVERY_NOT_FAILED",
    [S.DELIVERED]: "ORDER_ALREADY_DELIVERED",
    [S.SETTLED]: "ORDER_ALREADY_SETTLED",
  },
  postpone: {
    [S.PENDING]: "DELIVERY_NOT_FAILED",
    [S.ASSIGNED]: "DELIVERY_NOT_FAILED",
    [S.IN_TRANSIT]: "DELIVERY_NOT_FAILED",
    [S.RETRY]: "DELIVERY_NOT_FAILED",
    [S.DELIVERED]: "ORDER_ALREADY_DELIVERED",
    [S.SETTLED]: "ORDER_ALREADY_SETTLED",
  },
  deliver: {
    [S.PENDING]: "ORDER_NOT_ASSIGNED",
    // Pregunta 7 de la Fase 0: entregar sin haber marcado la salida es 409, no
    // sella la salida de paso.
    [S.ASSIGNED]: "ORDER_NOT_DEPARTED",
    [S.DELIVERED]: "ORDER_ALREADY_DELIVERED",
    [S.SETTLED]: "ORDER_ALREADY_SETTLED",
  },
  undoDeliver: {
    [S.PENDING]: "ORDER_NOT_DELIVERED",
    [S.ASSIGNED]: "ORDER_NOT_DELIVERED",
    [S.IN_TRANSIT]: "ORDER_NOT_DELIVERED",
    [S.FAILED_ATTEMPT]: "ORDER_NOT_DELIVERED",
    [S.RETRY]: "ORDER_NOT_DELIVERED",
    [S.SETTLED]: "ORDER_ALREADY_SETTLED",
  },
  settle: {
    [S.PENDING]: "ORDER_NOT_DELIVERED",
    [S.ASSIGNED]: "ORDER_NOT_DELIVERED",
    [S.IN_TRANSIT]: "ORDER_NOT_DELIVERED",
    [S.FAILED_ATTEMPT]: "ORDER_NOT_DELIVERED",
    [S.RETRY]: "ORDER_NOT_DELIVERED",
    [S.SETTLED]: "ORDER_ALREADY_SETTLED",
  },
  updateLocation: {
    [S.DELIVERED]: "ORDER_ALREADY_DELIVERED",
    [S.SETTLED]: "ORDER_ALREADY_SETTLED",
  },
};

describe("assertDeliveryAction — matriz de transiciones", () => {
  it("la matriz cubre todas las acciones", () => {
    expect(Object.keys(RECHAZOS).sort()).toEqual(Object.keys(DELIVERY_ACTIONS).sort());
  });

  for (const action of Object.keys(DELIVERY_ACTIONS)) {
    describe(action, () => {
      for (const [state, order] of Object.entries(EN)) {
        const code = RECHAZOS[action][state];

        if (code) {
          it(`${state} → 409 ${code}`, () => {
            expect(canDeliveryAction(state, action)).toBe(false);
            expect(() => assertDeliveryAction(order, action)).toThrow(
              expect.objectContaining({
                code,
                statusCode: 409,
                details: { deliveryState: state },
              }),
            );
          });
        } else {
          it(`${state} → permitido`, () => {
            expect(canDeliveryAction(state, action)).toBe(true);
            expect(assertDeliveryAction(order, action)).toBe(state);
          });
        }
      }
    });
  }

  it("una cancelada corta con el código de siempre, antes que el estado de reparto", () => {
    expect(() =>
      assertDeliveryAction({ ...EN[S.IN_TRANSIT], status: "CANCELLED" }, "deliver"),
    ).toThrow(expect.objectContaining({ code: "ORDER_ALREADY_CANCELLED", statusCode: 409 }));
  });

  it("un retiro en local no tiene acciones de reparto", () => {
    expect(() =>
      assertDeliveryAction(orden({ fulfillmentMethod: "PICKUP" }), "assign"),
    ).toThrow(expect.objectContaining({ code: "ORDER_NOT_DELIVERY", statusCode: 409 }));
  });

  it("una acción que no existe es un error del programador, no un 409", () => {
    expect(() => assertDeliveryAction(EN[S.PENDING], "despachar")).toThrow(
      expect.objectContaining({ code: "DELIVERY_ACTION_UNKNOWN", statusCode: 500 }),
    );
  });
});

describe("assertRunCanDepart", () => {
  it("sale una vuelta por salir con pedidos", () => {
    expect(() => assertRunCanDepart(porSalir, 2)).not.toThrow();
  });

  it("una vuelta que ya salió → 409 RUN_ALREADY_DEPARTED", () => {
    expect(() => assertRunCanDepart(salida, 2)).toThrow(
      expect.objectContaining({ code: "RUN_ALREADY_DEPARTED", statusCode: 409 }),
    );
  });

  it("una vuelta vacía → 409 RUN_EMPTY", () => {
    expect(() => assertRunCanDepart(porSalir, 0)).toThrow(
      expect.objectContaining({ code: "RUN_EMPTY", statusCode: 409 }),
    );
  });
});
