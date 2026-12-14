/**
 * Handlers de las tools del chatbot. AQUI vive la seguridad multi-tenant:
 *
 *  - `tenantId` y `user` se toman del CONTEXTO DEL SERVIDOR (closure), nunca de
 *    los argumentos que provee el LLM. El modelo solo elige filtros de dominio
 *    (query, productId, attributes). Asi un prompt no puede saltar de tenant.
 *  - Casi todas las tools son READ-ONLY. La UNICA excepcion de escritura es
 *    `createDraftOrder` (crea un pedido BORRADOR): aun asi el LLM solo propone
 *    productId + cantidad; el server resuelve precio, total, sena y tenant, y la
 *    orden nace SIN revisar (un humano la valida). El bot no puede tocar plata
 *    ni `paymentStatus`: es una propiedad de seguridad, no un olvido.
 *  - Cada tool devuelve una VISTA LIMITADA, nunca el objeto Prisma crudo: jamas
 *    se exponen `sku`, `imgPublicId` ni ids/estructura interna sensible.
 *  - `getMyOrderStatus` solo se ofrece (y ejecuta) si hay cliente logueado.
 *  - `createDraftOrder` solo se ofrece si hay un CANAL con identidad de cliente
 *    (hoy WhatsApp, donde el cliente es el wa_id y hay historial).
 *  - Respeta `TenantConfig.showOutOfStock`: si es false, oculta productos y
 *    variantes sin stock.
 *  - Combos (`product.type === "COMBO"`): el bot todavía no los vende — se
 *    listan/describen, pero `createDraftOrder` los rechaza con un mensaje
 *    amigable. Ver docs/servicios/dominio/Combos.md.
 *  - Servicios (`product.type === "SERVICIO"`): mismo criterio. Se describen
 *    (siempre disponibles: no tienen stock), pero pedirlos exige un turno —día,
 *    hora, para quién— que el bot no sabe tomar todavía. Ver
 *    docs/servicios/dominio/Servicios.md.
 */
import { ProductModel } from "../../catalog/products/products.service.js";
import { CategoryModel } from "../../catalog/categories/categories.service.js";
import { OrderModel } from "../../orders/orders.service.js";
import { TenantAttributeModel } from "../../tenants/tenant-attributes.service.js";
import { getProductPrice, lineSubtotal, resolveVariantForProduct } from "../../../shared/domain/price.js";
import {
  DEFAULT_SALE_UNIT,
  QUANTITY_DECIMALS,
  isContinuous,
  isValidQuantity,
  roundQuantity,
  saleUnitLabel,
} from "../../../shared/domain/sale-unit.js";
import {
  TOOL_DEFINITIONS,
  AUTHENTICATED_TOOLS,
  CHANNEL_ORDER_TOOLS,
} from "../../../shared/llm/tools/schema.js";

const SEARCH_LIMIT = 20;

/** Cuántos turnos de conversación guardamos como contexto de la orden del bot. */
const CONTEXT_TURNS = 12;

/**
 * ¿La variante matchea los atributos pedidos? Toda key pedida (valor no-null) debe
 * coincidir case-insensitive contra `variantAttrs[key]`; una key no pedida es
 * wildcard (misma semántica que tenía el filtro color/talle).
 */
const attributesMatch = (variantAttrs = {}, requested = {}) =>
  Object.entries(requested ?? {}).every(
    ([key, value]) =>
      value == null ||
      String(variantAttrs?.[String(key).toLowerCase()] ?? "").toLowerCase() ===
        String(value).toLowerCase()
  );

/**
 * Normaliza el argumento `attributes` que propone el LLM: puede venir como objeto
 * (Anthropic) o como JSON string (Gemini serializa los object sin properties, ver
 * shared/llm/providers/gemini.js). Cualquier cosa no parseable se trata como "sin
 * filtro" — el flujo de desambiguación pide los atributos de nuevo.
 */
const parseRequestedAttributes = (value) => {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed
        : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
};

/**
 * Arma el snapshot de conversación que se guarda en la orden creada por el bot.
 * El historial vive en Redis con TTL: la orden tiene que recordar su contexto.
 * Texto plano, acotado a los últimos turnos + el mensaje que cerró la compra.
 */
const buildCreationContext = (history = [], message = "") => {
  const turns = [...history.slice(-CONTEXT_TURNS)];
  if (message) turns.push({ role: "user", content: message });
  const lines = turns
    .filter((t) => t && typeof t.content === "string" && t.content.trim())
    .map((t) => `${t.role === "assistant" ? "Asistente" : "Cliente"}: ${t.content.trim()}`);
  return lines.join("\n").slice(0, 4000) || null;
};

/**
 * ¿Hay algo para vender de este producto? PRODUCTO mira si alguna variante activa
 * tiene stock (siempre hay al menos la principal). COMBO no tiene stock propio — se
 * reporta siempre disponible en v1 (el bot igual no lo vende, ver `createDraftOrder`).
 */
const hasStock = (product) => {
  if (product.type === "COMBO" || product.type === "SERVICIO") {
    return true;
  }
  // `roundQuantity` por el resto fantasma del stock Float (ver resolveProductStock):
  // sin esto el bot le ofrece al cliente un producto con 1.39e-16 kg disponibles.
  return (product.variants ?? []).some((v) => v.isActive && roundQuantity(v.stock) > 0);
};

/**
 * Precio para listados (sin variante puntual elegida todavía): COMBO usa
 * `Product.price` directo (su precio fijo); PRODUCTO muestra el precio de su
 * variante principal (referencial — el precio real se resuelve por variante elegida).
 */
const effectiveProductPrice = (product) =>
  getProductPrice(resolveVariantForProduct(product, null), product);

/**
 * La unidad de venta, SOLO cuando no es la de siempre. Si `precio` es el precio del kilo
 * y el bot no lo sabe, le contesta al cliente que el jamón sale $18.000 — este es el
 * único dato del payload que evita una respuesta directamente falsa. Se omite para
 * `UNIT` a propósito: el catálogo de un tenant que vende por unidad arma exactamente el
 * mismo payload que antes de que la columna existiera, sin gastar tokens en repetir
 * "u." en cada producto.
 */
const saleUnitOf = (product) =>
  product?.saleUnit && product.saleUnit !== DEFAULT_SALE_UNIT
    ? { unidad: product.saleUnitLabel ?? saleUnitLabel(product.saleUnit) }
    : {};

const normalizeSearch = (text) =>
  String(text)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/s$/, "");

/**
 * Ids de las categorías cuyo nombre contiene la búsqueda, con sus subcategorías.
 * El cliente pide «cookies» y el local las tiene como «Chips» u «Oreo» dentro de
 * «Cookies Clásicas»: buscar solo por nombre de producto le contesta que no hay.
 */
const categoryIdsMatching = async (tenantId, query) => {
  const term = normalizeSearch(query);
  if (!term) return [];
  const categories = await CategoryModel.getAll({ tenantId, onlyActive: true });
  const ids = new Set(
    categories.filter((c) => normalizeSearch(c.name).includes(term)).map((c) => c.id)
  );
  let grew = ids.size > 0;
  while (grew) {
    grew = false;
    for (const c of categories) {
      if (c.parentId != null && ids.has(c.parentId) && !ids.has(c.id)) {
        ids.add(c.id);
        grew = true;
      }
    }
  }
  return [...ids];
};

/** Carga un mapa id->nombre de categorias del tenant (para etiquetar productos). */
const loadCategoryNames = async (tenantId) => {
  const categories = await CategoryModel.getAll({ tenantId });
  return new Map(categories.map((c) => [c.id, c.name]));
};

/** Da forma legible al arbol de categorias, sin filtrar campos sensibles. */
const toCategoryView = (nodes = []) =>
  nodes.map((c) => ({
    id: c.id,
    name: c.name,
    ...(c.children?.length ? { subcategorias: toCategoryView(c.children) } : {}),
  }));

/**
 * Construye el contexto de tools para un request: la lista de specs que se le
 * ofrece al LLM (filtrando las de cliente logueado si es anonimo) y el ejecutor
 * `executeTool` que corre el handler con el tenant/user inyectados server-side.
 */
export const buildToolContext = ({ tenantId, user, config, channel }) => {
  const showOutOfStock = config?.showOutOfStock ?? false;
  // Las tools de pedido (escritura) solo se habilitan con un canal con identidad
  // de cliente. Hoy: WhatsApp (el cliente es el wa_id y hay historial).
  const orderToolsEnabled = channel?.kind === "whatsapp";

  const tools = TOOL_DEFINITIONS.filter((t) => {
    if (AUTHENTICATED_TOOLS.has(t.name) && !user) return false;
    if (CHANNEL_ORDER_TOOLS.has(t.name) && !orderToolsEnabled) return false;
    return true;
  });

  const resolveDraftItems = async (items) => {
    if (!Array.isArray(items) || items.length === 0) {
      return { error: "Decime al menos un producto y su cantidad." };
    }
    // Resolvemos productId(+attributes) -> { productId, variantId } server-side,
    // scopeado al tenant. El bot solo propone; el server valida catalogo y
    // desambigua contra las variantes del producto (todo PRODUCTO tiene al menos
    // la principal, así que siempre hay que resolver una).
    const resolved = [];
    const names = new Map();
    for (const raw of items) {
      const { productId, quantity, attributes, note } = raw ?? {};

      if (!Number.isInteger(productId)) {
        return { error: "Falta el identificador de algun producto." };
      }
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return { error: "La cantidad de cada producto tiene que ser un número mayor a 0." };
      }

      let product;
      try {
        product = await ProductModel.getById({ tenantId, id: productId, onlyAvailable: true });
      } catch {
        return { error: `No encontre el producto ${productId}.` };
      }

      // Si la cantidad puede llevar decimales depende de la unidad del producto, así
      // que recién se puede decidir acá, con el producto cargado. El bot devuelve el
      // motivo en castellano en vez de tirar: del otro lado hay un modelo que tiene
      // que poder corregirse solo y volver a intentar.
      if (!isValidQuantity(quantity, product.saleUnit)) {
        return {
          error: isContinuous(product.saleUnit)
            ? `La cantidad de "${product.name}" admite hasta ${QUANTITY_DECIMALS} decimales.`
            : `"${product.name}" se vende por ${saleUnitLabel(product.saleUnit)}: la cantidad tiene que ser entera.`,
        };
      }

      // Combos: el bot todavía no arma combos (requiere elegir componentes
      // dentro de un min/max) — se coordina por otro canal. Ver [[Combos]].
      if (product.type === "COMBO") {
        return {
          error: `"${product.name}" es un combo armable — por ahora esos se arman en el local, contactanos para coordinarlo.`,
        };
      }

      // Servicios: el pedido necesita un turno (día, hora, para quién) que el bot
      // todavía no toma. Sin esto, `priceItems` igual lo frenaría con
      // SERVICE_BOOKING_REQUIRED, pero como error crudo en medio del chat.
      if (product.type === "SERVICIO") {
        return {
          error: `"${product.name}" es un servicio con turno — por ahora los turnos se piden desde la tienda online o coordinándolo directamente con el local.`,
        };
      }

      const noteValue = typeof note === "string" ? note.slice(0, 150) : null;

      const variants = product.variants ?? [];
      const requested = parseRequestedAttributes(attributes);
      const candidates = variants.filter((v) =>
        attributesMatch(v.attributes, requested)
      );

      if (!candidates.length) {
        return { error: `No encontre esa variante de "${product.name}".` };
      }
      if (candidates.length > 1) {
        // Le pedimos al cliente los atributos con los labels del catálogo del
        // tenant (color/talle, sabor/tamaño...), no con las keys internas.
        const catalog = await TenantAttributeModel.get({ tenantId });
        const labels = catalog.map((attribute) => attribute.label.toLowerCase());
        const detalle = labels.length
          ? labels.join(" y/o ")
          : "los atributos de la variante";
        return {
          error: `"${product.name}" tiene varias variantes; indicame ${detalle}.`,
        };
      }

      names.set(productId, product.name);
      resolved.push({
        productId,
        variantId: candidates[0].id,
        quantity,
        note: noteValue,
      });
    }
    return { resolved, names };
  };

  /** Los errores de negocio vuelven al modelo como texto; el resto es un bug y explota. */
  const draftError = (err) => {
    const messages = {
      PRODUCT_NO_PRICE: "Alguno de los productos no tiene precio cargado.",
      PRODUCT_NOT_AVAILABLE: "Alguno de los productos ya no esta disponible.",
      VARIANT_NOT_AVAILABLE: "Alguno de los productos ya no esta disponible.",
      VARIANT_NOT_FOUND: "Alguno de los productos ya no esta disponible.",
      PAYMENT_METHOD_NOT_ENABLED: "Ese metodo de pago no lo acepta la tienda.",
      FULFILLMENT_METHOD_NOT_ENABLED: "Esa forma de entrega no la ofrece la tienda.",
      ADDRESS_MISSING: "Falta la direccion de entrega.",
    };
    if (messages[err.code]) return { error: messages[err.code] };
    throw err;
  };

  // El cliente escribe frases («cookies de chips») y el local nombra corto («Chips»,
  // dentro de «Cookies Clásicas»): primero cada palabra contra el nombre, después
  // la frase y cada palabra contra las categorías.
  const searchLoosely = async (phrase) => {
    const words = phrase
      .split(/\s+/)
      .map((word) => word.replace(/s$/i, ""))
      .filter((word) => normalizeSearch(word).length >= 3);

    const byName = await Promise.all(
      words.map((word) =>
        ProductModel.getAll({ tenantId, name: word, limit: SEARCH_LIMIT, offset: 0 })
      )
    );
    const categoryIds = [
      ...new Set(
        (await Promise.all([phrase, ...words].map((term) => categoryIdsMatching(tenantId, term)))).flat()
      ),
    ];
    const byCategory = categoryIds.length
      ? await ProductModel.getAll({ tenantId, categoryId: categoryIds, limit: SEARCH_LIMIT, offset: 0 })
      : [];

    const unique = new Map();
    for (const product of [...byName.flat(), ...byCategory]) unique.set(product.id, product);
    return [...unique.values()].slice(0, SEARCH_LIMIT);
  };

  const handlers = {
    async searchProducts({ query, categoryId } = {}) {
      const name = typeof query === "string" && query.trim() ? query.trim() : undefined;
      let products = await ProductModel.getAll({
        tenantId,
        name,
        categoryId: Number.isInteger(categoryId) ? categoryId : undefined,
        limit: SEARCH_LIMIT,
        offset: 0,
      });

      if (!products.length && name && !Number.isInteger(categoryId)) {
        products = await searchLoosely(name);
      }

      const categoryNames = await loadCategoryNames(tenantId);

      const visible = showOutOfStock
        ? products
        : products.filter(hasStock);

      const items = visible.map((p) => ({
        id: p.id,
        name: p.name,
        precio: effectiveProductPrice(p),
        ...saleUnitOf(p),
        categoria: p.categoryId != null ? categoryNames.get(p.categoryId) ?? null : null,
        hayStock: hasStock(p),
      }));

      return { cantidad: items.length, productos: items };
    },

    async getProductDetail({ productId } = {}) {
      if (!Number.isInteger(productId)) {
        return { error: "Falta el identificador del producto." };
      }

      const product = await ProductModel.getById({ tenantId, id: productId, onlyAvailable: true });

      if (product.type === "COMBO") {
        const disponible = hasStock(product);
        if (!disponible && !showOutOfStock) {
          return {
            name: product.name,
            description: product.description ?? null,
            precio: effectiveProductPrice(product),
            disponible: false,
          };
        }
        return {
          name: product.name,
          description: product.description ?? null,
          precio: effectiveProductPrice(product),
          disponible,
        };
      }

      // Un servicio no tiene stock: sus variantes (ej. tamaño del perro) están
      // siempre disponibles.
      let variantes = (product.variants ?? []).map((v) => ({
        atributos: v.attributes ?? {},
        precio: getProductPrice(v, product),
        disponible: product.type === "SERVICIO" || roundQuantity(v.stock) > 0,
      }));

      if (!showOutOfStock) {
        variantes = variantes.filter((v) => v.disponible);
      }

      return {
        name: product.name,
        description: product.description ?? null,
        precio: effectiveProductPrice(product),
        ...saleUnitOf(product),
        variantes,
      };
    },

    async checkAvailability({ productId, attributes } = {}) {
      if (!Number.isInteger(productId)) {
        return { error: "Falta el identificador del producto." };
      }

      const product = await ProductModel.getById({ tenantId, id: productId, onlyAvailable: true });

      if (product.type === "COMBO" || product.type === "SERVICIO") {
        return { disponible: true };
      }

      const variants = product.variants ?? [];
      const requested = parseRequestedAttributes(attributes);
      const matches = variants.filter((v) =>
        attributesMatch(v.attributes, requested)
      );

      // Sin variantes que matcheen el filtro pedido.
      if (!matches.length) {
        return { disponible: false };
      }

      const stock = roundQuantity(matches.reduce((sum, v) => sum + Math.max(0, v.stock), 0));
      const disponible = stock > 0;

      // Mostramos el stock solo cuando aporta (hay unidades) o el tenant permite
      // exponer productos sin stock.
      if (disponible || showOutOfStock) {
        return { disponible, stock };
      }
      return { disponible };
    },

    async listCategories() {
      const tree = await CategoryModel.getTree({ tenantId });
      return { categorias: toCategoryView(tree) };
    },

    async getMyOrderStatus({ orderId } = {}) {
      // Defensa en profundidad: aunque la tool no se ofrece a anonimos, nunca
      // ejecutamos sin user. El scope es por user.id Y tenantId.
      if (!user) {
        return { error: "Para consultar pedidos hay que iniciar sesion." };
      }
      if (!Number.isInteger(orderId)) {
        return { error: "Falta el numero de pedido." };
      }

      try {
        const order = await OrderModel.getUserOrderById({
          tenantId,
          userId: user.id,
          orderId,
        });

        return {
          estado: order.status,
          total: order.total,
          creada: order.createdAt,
          items: (order.orderItems ?? []).map((it) => ({
            producto: it.product?.name ?? null,
            cantidad: it.quantity,
            ...saleUnitOf(it.product),
          })),
        };
      } catch (err) {
        if (err.code === "ORDER_NOT_FOUND") {
          return { error: "No encontramos un pedido tuyo con ese numero." };
        }
        throw err;
      }
    },

    async previewOrder({ items } = {}) {
      if (!orderToolsEnabled) {
        return { error: "No puedo armar pedidos en este canal." };
      }
      const draft = await resolveDraftItems(items);
      if (draft.error) return draft;

      try {
        const { pricedItems, total, requiresDeposit, depositAmount } =
          await OrderModel.previewDraft({ tenantId, items: draft.resolved });
        return {
          lineas: pricedItems.map((it) => ({
            producto: draft.names.get(it.productId),
            cantidad: it.quantity,
            precioUnitario: it.price,
            subtotal: lineSubtotal(it.price, it.quantity),
            ...(it.discountTier
              ? { descuento: `${it.discountTier.discountPercentage}% por llevar ${it.discountTier.minQty} o mas` }
              : {}),
            ...(it.note ? { nota: it.note } : {}),
          })),
          total,
          ...(requiresDeposit ? { sena: depositAmount } : {}),
          envio: "si es envio a domicilio, el costo lo confirma la tienda",
        };
      } catch (err) {
        return draftError(err);
      }
    },

    async createDraftOrder({ items, fulfillmentMethod, addressText, paymentMethod } = {}) {
      // Defensa en profundidad: aunque la tool no se ofrece sin canal, nunca
      // creamos un pedido sin identidad de cliente.
      if (!orderToolsEnabled) {
        return { error: "No puedo registrar pedidos en este canal." };
      }
      // El panel no tiene dónde cargar el método de pago: una orden que nace sin él
      // queda trabada en FULFILLMENT_INCOMPLETE. Se pide antes de registrar.
      if (!fulfillmentMethod || !paymentMethod) {
        return { error: "Antes de registrar, preguntale cómo lo recibe y cómo paga." };
      }
      const draft = await resolveDraftItems(items);
      if (draft.error) return draft;

      try {
        const order = await OrderModel.createDraft({
          tenantId,
          items: draft.resolved,
          contactPhone: channel.waId ?? null,
          contactName: channel.contactName ?? null,
          creationContext: buildCreationContext(channel.history, channel.message),
          fulfillmentMethod: fulfillmentMethod ?? null,
          addressText: addressText ?? null,
          paymentMethod: paymentMethod ?? null,
        });

        return {
          created: true,
          pedido: order.id,
          total: order.total,
          requiereSena: order.requiresDeposit,
          sena: order.depositAmount,
        };
      } catch (err) {
        return draftError(err);
      }
    },
  };

  const executeTool = async (name, args) => {
    const handler = handlers[name];
    // Una tool no ofrecida (ej: getMyOrderStatus a un anonimo) nunca se ejecuta.
    if (!handler || !tools.some((t) => t.name === name)) {
      return { error: "Esa accion no esta disponible." };
    }
    return handler(args ?? {});
  };

  return { tools, executeTool };
};
