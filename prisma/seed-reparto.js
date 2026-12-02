// Repartidores y órdenes DELIVERY **ya despachadas**, para mirar a mano la hoja
// de ruta: `GET /couriers/:id/route?order=nearest`.
//
//   node prisma/seed-reparto.js                          # mesa-dulce
//   node prisma/seed-reparto.js acme
//   node prisma/seed-reparto.js mesa-dulce --reset       # borra lo que sembró antes
//   node prisma/seed-reparto.js mesa-dulce --origen=-31.5375,-68.5364
//
// POR QUÉ NO ALCANZA CON `prisma/mesa-dulce/ordenes.js` NI CON `seed-caja.js`:
// ninguno de los dos despacha, y la ruta filtra por `dispatchedAt != null`. Sin
// eso, el endpoint devuelve 200 con la lista vacía para todos los repartidores y
// el módulo se ve como si no funcionara. Tampoco siembran coordenadas, que es lo
// único que hace que `nearest`/`farthest` signifiquen algo: sin `addressLat/Lng`
// una entrega no se puede ordenar y cae en `unlocated`.
//
// EL DESPACHO VA POR PRISMA, NO POR `OrderModel.dispatchOrder`, por cuatro
// razones (ver `despachar()` más abajo). La consecuencia, dicha de frente: este
// script NO prueba el camino de despacho — eso es tests/orders-dispatch.test.js,
// y a mano el `POST /orders/:id/dispatch` que el propio script sugiere al final.
// Lo que sí garantiza es que las órdenes sembradas PASARÍAN `assertCanProduce`:
// nacen con `origin: ADMIN`, siempre con método de entrega y de pago, siempre con
// dirección o link de Maps, y con la parte transferida ya cobrada en las READY.
//
// Precondiciones: el tenant tiene que existir con catálogo y usuarios
// (`pnpm seed`, o los scripts del tenant). El origen del local lo carga solo si
// falta, porque sin origen la ruta no ordena nada.
import "dotenv/config";
import { pathToFileURL } from "node:url";

import prisma from "../shared/infra/prisma.js";
import { haversineKm, sortByDistanceFrom } from "../shared/utils/geo.js";
import { formatPhoneDisplay } from "../shared/utils/phone.js";
import { CourierModel } from "../modules/_frozen/dispatch/couriers.service.js";
import { elegirVariantes, seedOrdersForUser } from "./lib/seed-helpers.js";

const DEFAULT_SLUG = "mesa-dulce";

// Marca de agua de las órdenes de este script, en `paymentId`. Prefijo PROPIO y
// no `seed-order-`: así `--reset` no se lleva las órdenes de demo de
// `prisma/mesa-dulce/ordenes.js`, ni el `DELETE ... LIKE 'seed-order-%'` que ese
// script sugiere se lleva las de acá.
const TAG = "seed-reparto-";

// La misma idea para los repartidores, que no tienen más campo libre que `notes`.
// El dedup real lo da el unique (tenantId, phone) con los teléfonos fijos de
// abajo; esto es para que `--reset` sepa cuáles son suyos.
const MARCA = "[seed-reparto]";

// Plaza 25 de Mayo, Capital. Es el punto desde el que se miden todas las paradas.
const ORIGEN_SAN_JUAN = { lat: -31.5375, lng: -68.5364 };

// Direcciones a radios crecientes del origen, referenciadas POR ÍNDICE desde las
// entregas. La regla de diseño es el SALTO: más de 1 km entre una y la siguiente,
// para que el orden por cercanía se lea a ojo sin tener que calcular nada.
//
// El `km` de cada línea está medido contra ORIGEN_SAN_JUAN y es documentación: un
// tenant con otro origen cargado (el suyo manda, ver `asegurarOrigen`) va a tener
// distancias distintas y saltos más chicos. El resumen que imprime el script
// siempre recalcula con `haversineKm` desde el origen real, así que la lista que
// se compara contra el JSON es correcta igual.
const DIRECCIONES = [
  { texto: "Laprida 452 este, Capital", lat: -31.5352, lng: -68.531, km: 0.6 },
  { texto: "Av. Rioja 1237 sur, Capital", lat: -31.548, lng: -68.5375, km: 1.2 },
  { texto: "Av. José I. de la Roza 1890 oeste, Capital", lat: -31.539, lng: -68.557, km: 2.0 },
  { texto: "Av. Libertador Gral. San Martín 2650 oeste, Rivadavia", lat: -31.534, lng: -68.568, km: 3.0 },
  { texto: "Av. Benavídez 1425 oeste, Chimbas", lat: -31.506, lng: -68.558, km: 4.1 },
  { texto: "Mendoza 2380 sur, Villa Krause, Rawson", lat: -31.588, lng: -68.531, km: 5.6 },
  { texto: "Av. Rawson 4100 sur, Rawson", lat: -31.601, lng: -68.533, km: 7.1 },
  { texto: "Vidart 780, Santa Lucía", lat: -31.532, lng: -68.44, km: 9.2 },
  { texto: "Av. San Martín 5600 este, Santa Lucía", lat: -31.53, lng: -68.41, km: 11.9 },
  { texto: "Ruta 40 y Calle 5, Villa Aberastain, Pocito", lat: -31.66, lng: -68.58, km: 14.2 },
  { texto: "Av. Sarmiento 2900, Albardón", lat: -31.39, lng: -68.515, km: 16.4 },
];

// Link de Maps de una de las entregas: la que llega SIN calle escrita, como la
// manda el cliente que solo comparte la ubicación desde el teléfono. El host es
// lo único que el backend valida de este campo.
const LINK_MAPS = "https://maps.app.goo.gl/reparto-demo-rivadavia";

// Los teléfonos van con CARACTERÍSTICA y 10 dígitos a propósito: mesa-dulce no
// tiene `customerPhoneArea` cargada, así que un abonado suelto ("4500101") vuelve
// null de `normalizeCustomerPhone` y `CourierModel.create` tira 400
// INVALID_COURIER_PHONE. Son fijos para que correr el script dos veces reconozca
// a los mismos repartidores en vez de crear otros.
const REPARTIDORES = [
  {
    nombre: "Damián Carrizo",
    telefono: "2644500101",
    activo: true,
    porQue: "el caso legible: 6 entregas en la calle, y dos que ya salieron del circuito",
    entregas: [
      { dir: 0, status: "READY", pago: "CASH", envio: 1500, contacto: "Silvia Juárez", tel: "2644110001" },
      { dir: 2, status: "READY", pago: "MIXED", transferShare: 0.4, envio: 2500, contacto: "Marcos Peña", tel: "2644110002" },
      { dir: 5, status: "READY", pago: "TRANSFER", envio: 0, contacto: "Lucía Ferrer", tel: "2644110003" },
      // Sin contacto: el panel deja cargar una orden sin teléfono, y el
      // repartidor tiene que poder ver que ahí no hay a quién llamar.
      { dir: 9, status: "READY", pago: "CASH", envio: 3800 },
      // Sin calle escrita, solo el link: `mapsUrl` de la parada tiene que salir
      // de `addressMapsUrl` y no de una búsqueda por texto.
      { dir: 3, status: "READY", pago: "CASH", envio: 2500, soloLink: true, contacto: "Andrés Gil", tel: "2644110004" },
      // Sin coordenadas: cae en `unlocated`, aparte de las paradas ordenadas.
      { sinCoords: "Rivadavia 480, Capital", detalle: "Frente a la plaza, portón verde", status: "READY", pago: "CASH", contacto: "Paula Ríos", tel: "2644110005" },
      // Estas dos están despachadas pero ya NO están en la calle: la ruta las
      // tiene que dejar afuera (filtra COMPLETED y CANCELLED).
      { dir: 1, status: "COMPLETED", pago: "CASH", envio: 1500, contacto: "Jorge Mas", tel: "2644110006" },
      { dir: 4, status: "CANCELLED", pago: "TRANSFER", envio: 2500, contacto: "Elena Paz", tel: "2644110007" },
    ],
  },
  {
    nombre: "Yésica Toro",
    telefono: "2644500202",
    activo: true,
    porQue: "las 11 direcciones: más paradas que las 10 que aguanta un link de Maps",
    entregas: DIRECCIONES.map((_, i) => ({
      dir: i,
      status: "READY",
      pago: i % 3 === 0 ? "CASH" : i % 3 === 1 ? "MIXED" : "TRANSFER",
      transferShare: 0.5,
      envio: i <= 2 ? 1500 : i <= 6 ? 2500 : 3800,
      contacto: `Cliente ${i + 1}`,
      tel: `26441102${String(i).padStart(2, "0")}`,
    })),
  },
  {
    nombre: "Gonzalo Paz",
    telefono: "2644500303",
    activo: true,
    porQue: "sin entregas: la ruta vacía es 200 con route/whatsapp en null, no un 404",
    entregas: [],
  },
  {
    nombre: "Rubén Sosa",
    telefono: "2644500404",
    activo: false,
    porQue: "inactivo con una entrega encima: su ruta se ve igual, pero habilita dos 409",
    entregas: [{ dir: 6, status: "READY", pago: "CASH", envio: 2500, contacto: "Mirta Oro", tel: "2644110301" }],
  },
];

const plata = (n) =>
  `$${Number(n ?? 0).toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const km = (n) => `${n.toLocaleString("es-AR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;

function parseOrigen(raw) {
  if (!raw) return null;

  const [lat, lng] = raw.split(",").map((n) => Number(n.trim()));
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new Error(`Origen inválido: "${raw}". Se espera --origen=<lat>,<lng>.`);
  }

  return { lat, lng };
}

/**
 * El origen del local, que es lo único que `getRoute` necesita para ordenar
 * paradas. Si el tenant no lo tiene, se carga — sin origen el endpoint devuelve
 * las paradas sin ordenar y `route: null`, o sea que `?order=nearest` no se ve.
 *
 * NO se toca `deliveryPricingEnabled`: prenderlo sin escalones cargados deja todo
 * checkout DELIVERY en 409 DELIVERY_PRICING_NOT_CONFIGURED. Tener el origen y
 * cobrar por distancia son dos decisiones distintas (mismo criterio que
 * tests/courier-route.test.js).
 */
async function asegurarOrigen(tenantId, pedido) {
  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId },
    select: { deliveryOriginLat: true, deliveryOriginLng: true, fulfillmentMethodsEnabled: true },
  });

  if (!config) {
    throw new Error(
      `El tenant no tiene TenantConfig. Corré primero el config del tenant (ej. node prisma/mesa-dulce/config.js).`
    );
  }

  if (!config.fulfillmentMethodsEnabled.includes("DELIVERY")) {
    console.log("  OJO: el tenant no acepta DELIVERY en su perfil de venta.");
    console.log("       La hoja de ruta funciona igual (las órdenes se escriben derecho), pero el checkout no.");
  }

  const yaTiene = config.deliveryOriginLat != null && config.deliveryOriginLng != null;

  if (yaTiene && !pedido) {
    const origen = { lat: config.deliveryOriginLat, lng: config.deliveryOriginLng };
    console.log(`  -> origen del local: ${origen.lat} / ${origen.lng} (ya estaba cargado)`);
    return origen;
  }

  const origen = pedido ?? ORIGEN_SAN_JUAN;

  await prisma.tenantConfig.update({
    where: { tenantId },
    data: { deliveryOriginLat: origen.lat, deliveryOriginLng: origen.lng },
  });

  console.log(
    `  -> origen del local: ${origen.lat} / ${origen.lng} ` +
      (pedido ? "(pisado con --origen)" : "(no estaba cargado, se carga el centro de San Juan)")
  );
  console.log("     No se toca deliveryPricingEnabled: para ordenar paradas alcanza con el origen.");

  return origen;
}

/**
 * Crea el repartidor o alinea el que ya está al estado declarado. Se busca por
 * teléfono porque es el unique del modelo, y un E.164 ya normalizado atraviesa
 * `normalizeCourierPhone` sin cambiar, así que la búsqueda es estable entre
 * corridas.
 *
 * El alta va por `CourierModel.create` y no por `prisma.courier.create` para
 * quedarse con la normalización real del teléfono (la que usa la característica
 * del tenant) en vez de duplicarla acá.
 */
async function asegurarRepartidor({ tenantId, decl }) {
  const notas = `${decl.porQue} ${MARCA}`;
  const existente = await prisma.courier.findFirst({
    where: { tenantId, phone: { endsWith: decl.telefono } },
    select: { id: true },
  });

  if (existente) {
    return prisma.courier.update({
      where: { id: existente.id },
      data: { name: decl.nombre, isActive: decl.activo, notes: notas },
    });
  }

  const creado = await CourierModel.create({
    tenantId,
    name: decl.nombre,
    phone: decl.telefono,
    notes: notas,
  });

  // `create` no acepta `isActive`: un repartidor nace activo y se desactiva
  // después, que es el único camino que da el service.
  if (!decl.activo) {
    return prisma.courier.update({ where: { id: creado.id }, data: { isActive: false } });
  }

  return creado;
}

/** Una entrega declarada arriba, traducida al spec que entiende `seedOrdersForUser`. */
function especDeOrden(entrega, variantes, indice) {
  const dir = entrega.dir != null ? DIRECCIONES[entrega.dir] : null;

  // Las líneas rotan sobre el catálogo elegido para que las órdenes no salgan
  // todas con el mismo producto ni con el mismo total.
  const items = [
    { sku: variantes[indice % variantes.length].sku, quantity: 1 + (indice % 3) },
    { sku: variantes[(indice + 1) % variantes.length].sku, quantity: 1 + ((indice + 1) % 2) },
  ];

  return {
    status: entrega.status,
    daysAgo: 1 + (indice % 3),
    items,
    fulfillmentMethod: "DELIVERY",
    paymentMethod: entrega.pago,
    transferShare: entrega.transferShare,
    // `soloLink` deja la calle en null a propósito: alcanza con el link de Maps
    // para que la orden no quede trabada por ADDRESS_MISSING.
    addressText: entrega.sinCoords ?? (entrega.soloLink ? null : dir?.texto ?? null),
    addressDetails: entrega.detalle ?? null,
    addressLat: dir?.lat ?? null,
    addressLng: dir?.lng ?? null,
    addressMapsUrl: entrega.soloLink ? LINK_MAPS : null,
    deliveryFee: entrega.envio,
    contactName: entrega.contacto ?? null,
    contactPhone: entrega.tel ? `549${entrega.tel}` : null,
  };
}

/**
 * El sello de despacho, escrito derecho. Va por Prisma y no por
 * `OrderModel.dispatchOrder` porque:
 *
 *  1. `dispatchOrder` rechaza COMPLETED y CANCELLED, que son justamente las dos
 *     entregas que prueban que la ruta las excluye. El rodeo (despachar en READY
 *     y después `updateOrderStatus`) dispara settlement de caja, descuento de
 *     stock e invalidación de cache, y pisa los `payments` que el seed acaba de
 *     escribir: la plata dejaría de ser la que el script imprimió.
 *  2. Tampoco puede despachar al repartidor inactivo (409 COURIER_INACTIVE).
 *  3. Coherencia de capa: las órdenes ya nacen por `prisma.order.create` desde el
 *     helper, sin pasar por `OrderModel.create`. Pasar solo el despacho por el
 *     service sería realismo de adorno.
 *  4. Mantiene el script sin Redis, y por lo tanto sin `closeRedis()`.
 *
 * Los tres campos viajan juntos por el CHECK `Order_dispatch_complete_check`.
 * `updatedAt` se fija a mano: si no, una orden de hace días aparece en el tablero
 * como recién tocada.
 *
 * Las abiertas van a una vuelta YA SALIDA del repartidor (la crea `vueltaDe`): sin
 * vuelta, una orden con cadete se lee como «sin asignar». Las terminales quedan
 * sin vuelta, como las de antes de que existieran.
 */
async function despachar({ orden, courierId, adminId, minuto, vuelta }) {
  const dispatchedAt = new Date(orden.createdAt.getTime() + (60 + minuto * 7) * 60 * 1000);
  const abierta = !["COMPLETED", "CANCELLED"].includes(orden.status);

  return prisma.order.update({
    where: { id: orden.id },
    data: {
      courierId,
      dispatchedAt,
      dispatchedById: adminId,
      updatedAt: dispatchedAt,
      ...(abierta && { deliveryRunId: (await vuelta()).id, runPosition: minuto + 1 }),
    },
  });
}

/** Una vuelta salida por repartidor, creada recién cuando la primera orden abierta la pide. */
function vueltaDe({ tenantId, courierId }) {
  let run = null;

  return async () => {
    run ??= await prisma.deliveryRun.create({
      data: { tenantId, courierId, departedAt: new Date() },
    });
    return run;
  };
}

async function resetear(tenantId) {
  console.log("== Borrando lo que sembró la corrida anterior ==");

  // Primero las órdenes: es lo que libera las referencias a los repartidores. La
  // cascada del schema se lleva items, cobros, comprobantes e historial.
  const { count } = await prisma.order.deleteMany({
    where: { tenantId, paymentId: { startsWith: TAG } },
  });
  console.log(`  -> ${count} órdenes borradas`);

  // Las vueltas que quedaron vacías: sin esto, `CourierModel.delete` ve una vuelta
  // y desactiva al repartidor en vez de borrarlo. Las que todavía tienen una orden
  // real (alguien despachó a mano) se quedan.
  await prisma.deliveryRun.deleteMany({
    where: { tenantId, courier: { notes: { endsWith: MARCA } }, orders: { none: {} } },
  });

  // Después los repartidores, por `CourierModel.delete` y no `deleteMany`: si
  // alguien despachó a mano una orden REAL a uno de estos, el delete crudo
  // rompería con un P2003 ilegible. El 409 del service es exactamente ese caso, y
  // el camino que él mismo recomienda es desactivarlo.
  const mios = await prisma.courier.findMany({
    where: { tenantId, notes: { endsWith: MARCA } },
    select: { id: true, name: true },
  });

  let borrados = 0;

  for (const courier of mios) {
    try {
      await CourierModel.delete({ tenantId, id: courier.id });
      borrados += 1;
    } catch (err) {
      if (err.code !== "COURIER_HAS_ORDERS") throw err;

      await prisma.courier.update({ where: { id: courier.id }, data: { isActive: false } });
      console.log(
        `  OJO: "${courier.name}" tiene ${err.details.orders} órdenes que no son de este script ` +
          "(alguien lo despachó a mano): se desactiva en vez de borrarlo."
      );
    }
  }

  console.log(`  -> ${borrados} repartidores borrados`);
}

function imprimirRuta({ courier, entregas, origen }) {
  console.log(`\n${courier.name} (#${courier.id}) — lo que tiene que devolver ?order=nearest:`);

  const enLaCalle = entregas.filter(({ orden }) => !["COMPLETED", "CANCELLED"].includes(orden.status));
  const localizadas = enLaCalle.filter(({ orden }) => orden.addressLat != null);
  const sinCoords = enLaCalle.filter(({ orden }) => orden.addressLat == null);
  const afuera = entregas.filter(({ orden }) => ["COMPLETED", "CANCELLED"].includes(orden.status));

  if (!enLaCalle.length) {
    console.log("  (nada en la calle: stops [], unlocated [], route null, whatsapp null — y 200, no 404)");
    return;
  }

  // Se ordena con las MISMAS funciones que usa el endpoint. Es circular a
  // propósito: el valor no es verificar nada, es darle al humano la lista contra
  // la cual comparar el JSON que le devuelve la API.
  const ordenadas = sortByDistanceFrom(origen, localizadas, "nearest", ({ orden }) => ({
    lat: orden.addressLat,
    lng: orden.addressLng,
  }));

  ordenadas.forEach(({ orden }, i) => {
    const distancia = haversineKm(origen, { lat: orden.addressLat, lng: orden.addressLng });
    const cobrar =
      orden.paymentMethod === "TRANSFER"
        ? "YA PAGADO"
        : `cobrar ${plata(orden.paymentMethod === "MIXED" ? orden.cashAmount : orden.total)}`;
    const envio =
      orden.deliveryFee == null
        ? "sin envío"
        : orden.deliveryFee === 0
          ? "envío bonificado"
          : `envío ${plata(orden.deliveryFee)}`;
    const nota = orden.addressText == null ? "  (sin calle: va por el link de Maps)" : "";

    console.log(
      `  ${String(i + 1).padStart(2)}. ${km(distancia).padStart(8)}  #${orden.id} ` +
        `${orden.status.padEnd(9)} ${orden.paymentMethod.padEnd(8)} ${plata(orden.total).padStart(13)}  ` +
        `${cobrar.padEnd(20)} ${envio}${nota}`
    );
  });

  for (const { orden } of sinCoords) {
    console.log(`      sin coords  #${orden.id} ${orden.status.padEnd(9)} -> cae en \`unlocated\`, aparte de la ruta`);
  }

  if (localizadas.length > 10) {
    console.log(
      `  -> ${localizadas.length} paradas con coordenadas: el link de Maps aguanta 10, ` +
        `así que route.omitted tiene que dar ${localizadas.length - 10}`
    );
  }

  if (afuera.length) {
    const ids = afuera.map(({ orden }) => `#${orden.id} ${orden.status}`).join(", ");
    console.log(`  -> fuera de la ruta: ${ids} (despachadas, pero ya no están en la calle)`);
  }
}

export async function seedReparto({ slug = DEFAULT_SLUG, reset = false, origen: origenRaw } = {}) {
  const tenant = await prisma.tenant.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true },
  });
  if (!tenant) {
    throw new Error(`Tenant "${slug}" no encontrado. Corré primero "pnpm seed".`);
  }

  const [admin, customer] = await Promise.all([
    prisma.user.findFirst({
      where: { tenantId: tenant.id, role: "ADMIN" },
      select: { id: true, email: true },
    }),
    prisma.user.findFirst({ where: { tenantId: tenant.id, role: "CUSTOMER" }, select: { id: true } }),
  ]);
  if (!admin || !customer) {
    throw new Error(`Faltan usuarios ADMIN/CUSTOMER de "${slug}" — corré primero "pnpm seed".`);
  }

  console.log(`== Reparto de prueba: ${tenant.name} (${tenant.slug}) ==\n`);

  if (reset) {
    await resetear(tenant.id);
    console.log();
  }

  const yaSembrado = await prisma.order.count({
    where: { tenantId: tenant.id, paymentId: { startsWith: TAG } },
  });
  if (yaSembrado) {
    console.log(`  -> ya hay ${yaSembrado} entregas sembradas por este script, no se toca nada.`);
    console.log("     Para regenerarlas: node prisma/seed-reparto.js " + slug + " --reset");
    return;
  }

  console.log("Local:");
  const origen = await asegurarOrigen(tenant.id, parseOrigen(origenRaw));

  const variantes = await elegirVariantes(tenant.id, 4);
  console.log(`  -> catálogo: ${variantes.map((v) => v.sku).join(", ")}`);

  const resumen = [];

  for (const decl of REPARTIDORES) {
    const courier = await asegurarRepartidor({ tenantId: tenant.id, decl });

    const specs = decl.entregas.map((entrega, i) => especDeOrden(entrega, variantes, i));
    const ordenes = await seedOrdersForUser({
      tenantId: tenant.id,
      userId: customer.id,
      orders: specs,
      reviewerId: admin.id,
      tag: TAG,
    });

    // El helper saltea en silencio un spec cuyos SKUs no resuelven. Si eso pasa,
    // la asignación repartidor↔entrega se corre y el resumen miente: mejor morir
    // acá con el número a la vista.
    if (ordenes.length !== specs.length) {
      throw new Error(
        `Se crearon ${ordenes.length} de ${specs.length} entregas de "${decl.nombre}": ` +
          "el catálogo del tenant cambió debajo del script."
      );
    }

    const entregas = [];
    const vuelta = vueltaDe({ tenantId: tenant.id, courierId: courier.id });

    for (const [i, orden] of ordenes.entries()) {
      const despachada = await despachar({
        orden,
        courierId: courier.id,
        adminId: admin.id,
        minuto: i,
        vuelta,
      });
      entregas.push({ orden: despachada });
    }

    resumen.push({ courier, decl, entregas });
  }

  console.log("\nRepartidores:");
  for (const { courier, entregas } of resumen) {
    const enLaCalle = entregas.filter(
      ({ orden }) => !["COMPLETED", "CANCELLED"].includes(orden.status)
    ).length;

    console.log(
      `  #${String(courier.id).padEnd(4)} ${courier.name.padEnd(14)} ` +
        `${(formatPhoneDisplay(courier.phone) ?? courier.phone).padEnd(20)} ` +
        `${(courier.isActive ? "activo" : "INACTIVO").padEnd(9)} ` +
        `${String(entregas.length).padStart(2)} ${entregas.length === 1 ? "despachada " : "despachadas"} ` +
        `(${enLaCalle} en la calle)`
    );
  }

  for (const { courier, entregas } of resumen) {
    imprimirRuta({ courier, entregas, origen });
  }

  imprimirComoProbar({ resumen, admin, slug });
}

function imprimirComoProbar({ resumen, admin, slug }) {
  const puerto = process.env.PORT ?? 4000;
  const base = `http://localhost:${puerto}`;
  const [a, b, c, d] = resumen.map(({ courier }) => courier.id);
  const ordenDeD = resumen[3]?.entregas[0]?.orden?.id;

  console.log("\n== Probalo ==");
  console.log("  1) La cookie de sesión. El endpoint exige `access_token` por cookie:");
  console.log("     `verifyToken` NO acepta Authorization: Bearer, así que un token en el header da 401.");
  console.log(`       curl -s -c cookies.txt -X POST ${base}/auth/login \\`);
  console.log("         -H 'Content-Type: application/json' \\");
  console.log(`         -d '{"email":"${admin.email}","password":"<la password del admin>"}'`);
  console.log("     (si la base salió de `pnpm seed`, la password es password123)");
  console.log();
  console.log("  2) La hoja de ruta, en los dos sentidos. La 1ra de una tiene que ser la última de la otra:");
  console.log(`       curl -s -b cookies.txt '${base}/couriers/${a}/route?order=nearest'  | jq '.stops[].id'`);
  console.log(`       curl -s -b cookies.txt '${base}/couriers/${a}/route?order=farthest' | jq '.stops[].id'`);
  console.log();
  console.log("  3) Más de 10 paradas: `route.omitted` deja de ser 0, y el mensaje de WhatsApp lo avisa.");
  console.log("     Cambiar el orden cambia CUÁL queda afuera:");
  console.log(`       curl -s -b cookies.txt '${base}/couriers/${b}/route' | jq '.route, .whatsapp.message'`);
  console.log();
  console.log("  4) Un repartidor sin nada: 200 con stops [], route null y whatsapp null (no 404):");
  console.log(`       curl -s -b cookies.txt '${base}/couriers/${c}/route' | jq`);
  console.log();
  console.log("  5) El inactivo: su ruta se ve igual, pero no acepta despachos ni se puede borrar:");
  console.log(`       curl -s -b cookies.txt -X POST ${base}/orders/${ordenDeD}/dispatch \\`);
  console.log(`         -H 'Content-Type: application/json' -d '{"courierId":${d}}'   # 409 COURIER_INACTIVE`);
  console.log(`       curl -s -b cookies.txt -X DELETE ${base}/couriers/${d}          # 409 COURIER_HAS_ORDERS`);
  console.log();
  console.log(`  Para empezar de nuevo: node prisma/seed-reparto.js ${slug} --reset`);
}

const isDirectRun = import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const args = process.argv.slice(2);
  const slug = args.find((arg) => !arg.startsWith("--")) ?? DEFAULT_SLUG;
  const origen = args.find((arg) => arg.startsWith("--origen="))?.split("=")[1];

  seedReparto({ slug, reset: args.includes("--reset"), origen })
    .then(() => console.log("\nListo."))
    .catch((err) => {
      console.error(`\n${err.message ?? err}`);
      if (err.details) console.error(err.details);
      process.exitCode = 1;
    })
    // Sin `closeRedis()` a propósito: el único service que se importa es
    // modules/_frozen/dispatch/couriers.service.js, que es prisma + lib/phone + lib/geo y no toca Redis.
    // Si algún día entra modules/orders/orders.service.js, hay que agregarlo o el proceso
    // queda colgado.
    .finally(() => prisma.$disconnect());
}
