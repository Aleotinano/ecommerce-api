import prisma from "../../../shared/infra/prisma.js";
import { createError } from "../../../shared/utils/error.js";
import { normalizeCustomerPhone } from "../../../shared/utils/phone.js";
import { sortByDistanceFrom } from "../../../shared/utils/geo.js";
import { createPanelAccount } from "../../staff/staff.service.js";
import { hashPassword } from "../../../shared/utils/password.js";

const COURIER_SELECT = {
  id: true,
  name: true,
  phone: true,
  isActive: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  user: { select: { email: true, isActive: true } },
};

/**
 * `access` y no `user`: para el panel es «si puede entrar a Mis envíos y con qué
 * email», no un usuario más. `null` = no tiene cuenta, y funciona igual que
 * siempre, con el link de WhatsApp.
 */
function courierView(courier) {
  if (!courier) return courier;
  const { user, ...rest } = courier;
  return { ...rest, access: user ? { email: user.email, isActive: user.isActive } : null };
}

/**
 * El nombre de usuario de un repartidor sale de su nombre («Pau Gómez» →
 * `pau_gomez`), con un número si ya está tomado en el tenant: el login es por
 * email, el nombre de usuario solo tiene que ser único.
 */
async function courierUsername(client, tenantId, name) {
  const base =
    name
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 16) || "repartidor";
  const candidate = base.length >= 3 ? base : `${base}_rep`;

  for (let suffix = 0; suffix < 100; suffix += 1) {
    const username = suffix === 0 ? candidate : `${candidate}${suffix}`;
    const taken = await client.user.findFirst({ where: { tenantId, username }, select: { id: true } });
    if (!taken) return username;
  }

  throw createError("No se pudo armar un nombre de usuario libre", "USERNAME_TAKEN", 409);
}

async function findCourierWithAccess(client, { tenantId, id }) {
  const courier = await client.courier.findFirst({
    where: { id, tenantId },
    select: { id: true, name: true, isActive: true, userId: true },
  });

  if (!courier) {
    throw createError("El repartidor no existe", "COURIER_NOT_FOUND", 404);
  }

  return courier;
}

/**
 * Mismo criterio que `Order.contactPhone`: se normaliza a dígitos E.164 con la
 * característica del tenant, para que el número sirva de verdad en un link
 * `wa.me` (modules/orders/lib/whatsapp-link.js). A diferencia del cliente, acá SIEMPRE hace
 * falta un teléfono usable — un repartidor sin WhatsApp no sirve para lo único
 * que existe esta tabla.
 */
async function normalizeCourierPhone(tenantId, raw) {
  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: { customerPhoneCountry: true, customerPhoneArea: true },
  });

  const normalized = normalizeCustomerPhone(raw, {
    country: config?.customerPhoneCountry ?? "54",
    area: config?.customerPhoneArea ?? null,
  });

  if (!normalized) {
    throw createError(
      "El teléfono no parece válido. Revisá que tenga característica y número.",
      "INVALID_COURIER_PHONE",
      400
    );
  }

  return normalized;
}

async function assertPhoneAvailable(tenantId, phone, { excludeId } = {}) {
  const existing = await prisma.courier.findFirst({
    where: { tenantId, phone, ...(excludeId != null ? { id: { not: excludeId } } : {}) },
    select: { id: true },
  });

  if (existing) {
    throw createError(
      "Ya hay un repartidor con ese teléfono",
      "COURIER_PHONE_ALREADY_EXISTS",
      409
    );
  }
}

// Lo que el mensaje de ruta necesita de cada orden, sin los items: el texto no
// los lista, y traer N órdenes con sus variantes para descartarlas cuesta caro
// al pedo. `payments` NO es opcional aunque parezca peso muerto — sin el libro
// de cobros, `paymentSummary` (modules/orders/lib/state.js) estima desde los sellos
// y el "a cobrar" que lee el repartidor deja de coincidir con el arqueo.
const ROUTE_ORDER_SELECT = {
  id: true,
  status: true,
  contactName: true,
  contactPhone: true,
  addressText: true,
  addressDetails: true,
  addressLat: true,
  addressLng: true,
  addressMapsUrl: true,
  total: true,
  deliveryFee: true,
  paymentMethod: true,
  cashAmount: true,
  transferAmount: true,
  cashChangeFor: true,
  dispatchedAt: true,
  collectedVia: true,
  payments: true,
};

export const CourierModel = {
  async getAll({ tenantId, isActive }) {
    const where = { tenantId };
    if (isActive !== undefined) where.isActive = isActive;

    const couriers = await prisma.courier.findMany({
      where,
      select: COURIER_SELECT,
      orderBy: { name: "asc" },
    });
    return couriers.map(courierView);
  },

  async getById({ tenantId, id }) {
    const courier = await prisma.courier.findFirst({
      where: { id, tenantId },
      select: COURIER_SELECT,
    });

    if (!courier) {
      throw createError("El repartidor no existe", "COURIER_NOT_FOUND", 404);
    }

    return courierView(courier);
  },

  /**
   * La ficha de la cuenta logueada, para «Mis envíos». La cuenta de un repartidor
   * nace colgada de su ficha (`grantAccess`), así que no encontrarla es una cuenta
   * armada a mano: se dice, en vez de contestar una lista vacía que parezca «hoy
   * no tenés nada».
   */
  async getForUser({ tenantId, userId }) {
    const courier = await prisma.courier.findFirst({
      where: { tenantId, userId },
      select: { id: true, name: true, isActive: true },
    });

    if (!courier) {
      throw createError(
        "Tu cuenta no está ligada a ningún repartidor",
        "COURIER_NOT_LINKED",
        409
      );
    }
    if (!courier.isActive) {
      throw createError("El repartidor está dado de baja", "COURIER_INACTIVE", 409);
    }

    return { id: courier.id, name: courier.name };
  },

  /**
   * Las entregas que el repartidor tiene encima ahora mismo, ordenadas para
   * recorrerlas. Lectura pura: no marca nada, así que volver a pedirla después
   * de cancelar un pedido devuelve la lista al día.
   *
   * Las órdenes sin coordenada (mostrador, bot) salen aparte en `unlocated`: no
   * se pueden ordenar por cercanía, y meterlas en el medio del recorrido le
   * haría creer al repartidor que la secuencia es una ruta.
   *
   * Un tenant sin origen cargado no rompe — devuelve `origin: null` y las
   * paradas sin ordenar. Tener repartidores no obliga a cobrar por distancia.
   */
  async getRoute({ tenantId, id, order = "nearest" }) {
    const courier = await prisma.courier.findFirst({
      where: { id, tenantId },
      select: COURIER_SELECT,
    });

    if (!courier) {
      throw createError("El repartidor no existe", "COURIER_NOT_FOUND", 404);
    }

    const [config, orders] = await Promise.all([
      prisma.tenantConfig.findUnique({
        where: { tenantId },
        select: { deliveryOriginLat: true, deliveryOriginLng: true, currency: true },
      }),
      prisma.order.findMany({
        // El `tenantId` va explícito aunque `courierId` ya lo implique: es la
        // regla del repo, y es lo que hace que el test de aislamiento signifique
        // algo si alguien cambia esta query.
        where: {
          tenantId,
          courierId: id,
          dispatchedAt: { not: null },
          // Lo entregado ya no está en el recorrido, aunque siga sin rendir.
          deliveredAt: null,
          status: { notIn: ["COMPLETED", "CANCELLED"] },
        },
        select: ROUTE_ORDER_SELECT,
        orderBy: { dispatchedAt: "asc" },
      }),
    ]);

    const origin =
      config?.deliveryOriginLat != null && config?.deliveryOriginLng != null
        ? { lat: config.deliveryOriginLat, lng: config.deliveryOriginLng }
        : null;

    const located = orders.filter((o) => o.addressLat != null && o.addressLng != null);
    const unlocated = orders.filter((o) => o.addressLat == null || o.addressLng == null);

    const stops = origin
      ? sortByDistanceFrom(origin, located, order, (o) => ({
          lat: o.addressLat,
          lng: o.addressLng,
        }))
      : located;

    return {
      courier: courierView(courier),
      stops,
      unlocated,
      origin,
      currency: config?.currency ?? "ARS",
    };
  },

  async create({ tenantId, name, phone, notes }) {
    const normalizedPhone = await normalizeCourierPhone(tenantId, phone);
    await assertPhoneAvailable(tenantId, normalizedPhone);

    const courier = await prisma.courier.create({
      data: { tenantId, name, phone: normalizedPhone, notes: notes ?? null },
      select: COURIER_SELECT,
    });
    return courierView(courier);
  },

  async edit({ tenantId, id, name, phone, isActive, notes }) {
    const courier = await prisma.courier.findFirst({ where: { id, tenantId } });
    if (!courier) {
      throw createError("El repartidor no existe", "COURIER_NOT_FOUND", 404);
    }

    let normalizedPhone;
    if (phone !== undefined) {
      normalizedPhone = await normalizeCourierPhone(tenantId, phone);
      await assertPhoneAvailable(tenantId, normalizedPhone, { excludeId: id });
    }

    return prisma.$transaction(async (tx) => {
      // Un repartidor dado de baja no puede seguir entrando a Mis envíos. Al
      // reactivarlo la cuenta NO vuelve sola: se la vuelve a prender a mano.
      if (isActive === false && courier.userId) {
        await tx.user.update({ where: { id: courier.userId }, data: { isActive: false } });
      }

      const updated = await tx.courier.update({
        where: { id },
        data: {
          ...(name !== undefined && { name }),
          ...(normalizedPhone !== undefined && { phone: normalizedPhone }),
          ...(isActive !== undefined && { isActive }),
          ...(notes !== undefined && { notes }),
        },
        select: COURIER_SELECT,
      });
      return courierView(updated);
    });
  },

  /**
   * «Darle acceso»: la cuenta con la que el repartidor entra a Mis envíos. El
   * nombre de usuario sale de su ficha; el email y la contraseña los carga quien
   * lo da de alta, y la contraseña se la entrega a mano.
   */
  async grantAccess({ tenantId, id, email, password }) {
    return prisma.$transaction(async (tx) => {
      const courier = await findCourierWithAccess(tx, { tenantId, id });

      if (courier.userId) {
        throw createError("El repartidor ya tiene una cuenta", "COURIER_HAS_ACCESS", 409);
      }
      if (!courier.isActive) {
        throw createError("El repartidor está inactivo", "COURIER_INACTIVE", 409);
      }

      const user = await createPanelAccount(tx, {
        tenantId,
        username: await courierUsername(tx, tenantId, courier.name),
        email,
        password,
        role: "COURIER",
      });

      const updated = await tx.courier.update({
        where: { id },
        data: { userId: user.id },
        select: COURIER_SELECT,
      });
      return courierView(updated);
    });
  },

  /** Prender o apagar la cuenta sin tocar la ficha: sigue pudiendo recibir el WhatsApp. */
  async setAccess({ tenantId, id, isActive }) {
    const courier = await findCourierWithAccess(prisma, { tenantId, id });

    if (!courier.userId) {
      throw createError("El repartidor no tiene cuenta", "COURIER_NO_ACCESS", 404);
    }
    if (isActive && !courier.isActive) {
      throw createError("El repartidor está inactivo", "COURIER_INACTIVE", 409);
    }

    await prisma.user.update({ where: { id: courier.userId }, data: { isActive } });
    return this.getById({ tenantId, id });
  },

  async resetAccessPassword({ tenantId, id, password }) {
    const courier = await findCourierWithAccess(prisma, { tenantId, id });

    if (!courier.userId) {
      throw createError("El repartidor no tiene cuenta", "COURIER_NO_ACCESS", 404);
    }

    await prisma.user.update({
      where: { id: courier.userId },
      data: { password: await hashPassword(password) },
    });
  },

  async delete({ tenantId, id }) {
    const courier = await prisma.courier.findFirst({
      where: { id, tenantId },
      select: {
        id: true,
        userId: true,
        _count: { select: { orders: true, runs: true, settlements: true } },
      },
    });

    if (!courier) {
      throw createError("El repartidor no existe", "COURIER_NOT_FOUND", 404);
    }

    // FK RESTRICT en Order.courierId, y también en sus vueltas y rendiciones: un
    // DELETE con cualquiera de las tres rompería en Postgres con un 500 ilegible.
    // Se corta antes, con un error que dice qué hacer en su lugar — el camino
    // para sacarlo de circulación es `isActive: false`, no borrarlo.
    const { orders, runs, settlements } = courier._count;
    if (orders > 0 || runs > 0 || settlements > 0) {
      const error = createError(
        "El repartidor tiene órdenes despachadas: no se puede borrar, desactivalo",
        "COURIER_HAS_ORDERS",
        409
      );
      error.details = { orders, runs, settlements };
      throw error;
    }

    // La cuenta no se borra (la nombraría algo que ya no existe): se apaga, para
    // que no quede un usuario con rol de repartidor entrando a una pantalla vacía.
    await prisma.$transaction([
      prisma.courier.delete({ where: { id } }),
      ...(courier.userId
        ? [prisma.user.update({ where: { id: courier.userId }, data: { isActive: false } })]
        : []),
    ]);
  },
};
