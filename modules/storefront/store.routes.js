import { Router } from "express";
import { resolveTenantFromSlug } from "../tenants/tenant.middleware.js";
import { storeCors } from "../../shared/middleware/cors.js";
import {
  ssrReadLimiter,
  browserReadLimiter,
} from "../../shared/middleware/rateLimit.js";
import { storeCacheHeaders } from "./store-cache.middleware.js";
import { requireShopMode } from "./store-mode.middleware.js";
import { storeAuthRouter } from "../auth/store-auth.routes.js";
import { storeProductsRouter } from "../catalog/products/store-products.routes.js";
import { storeCategoriesRouter } from "../catalog/categories/store-categories.routes.js";
import { storeCartRouter } from "../cart/store-cart.routes.js";
import { storeOrdersRouter } from "../orders/store-orders.routes.js";
import { storeAddressesRouter } from "../addresses/store-addresses.routes.js";
import { storeConfigRouter } from "../tenants/store-config.routes.js";
import { storeMercadopagoRouter } from "../payments/store-mercadopago.routes.js";
import { storeChatRouter } from "../_beta/chat/store-chat.routes.js";
import { storePageRouter } from "./store-page.routes.js";
import { storeShippingRouter } from "../shipping/store-shipping.routes.js";

export const storeRouter = Router();

storeRouter.use(storeCors());
storeRouter.use(storeCacheHeaders);
storeRouter.use(resolveTenantFromSlug);

storeRouter.use("/auth", storeAuthRouter);
storeRouter.use("/products", storeProductsRouter);
storeRouter.use("/categories", storeCategoriesRouter);
// Las dos rutas de COMPRA, y las únicas con `requireShopMode`: un tenant en modo
// carta (`storeMode: MENU`) no tiene carrito ni checkout, y hasta acá eso lo apagaba
// solo el front. Los routers van bloqueados enteros: si la tienda no vende, un
// historial de pedidos del cliente tampoco tiene qué mostrar. El backoffice no se
// toca — el mostrador sigue cargando ventas.
storeRouter.use("/cart", requireShopMode, storeCartRouter);
storeRouter.use("/orders", requireShopMode, storeOrdersRouter);
// Cotizar el envío es parte del checkout: un tenant en modo carta no tiene
// checkout que cotizar, mismo criterio que /cart y /orders de arriba.
storeRouter.use("/delivery", requireShopMode, storeShippingRouter);
storeRouter.use("/addresses", storeAddressesRouter);
// `/config` y `/page` las pide el SERVIDOR de Vercel en cada render de la home, no
// el browser: llegan todas con la misma IP de egreso. Salteadas del limiter general
// —que las metería a todas en un solo balde— y repartidas en dos techos según quién
// llame: el del SSR agrega una tienda entera, el del browser es una persona. Cada
// request pasa por exactamente uno. Ver shared/middleware/rateLimit.js -> SSR_PATHS.
storeRouter.use("/config", ssrReadLimiter, browserReadLimiter, storeConfigRouter);
storeRouter.use("/page", ssrReadLimiter, browserReadLimiter, storePageRouter);
storeRouter.use("/mercadopago", storeMercadopagoRouter);
storeRouter.use("/chat", storeChatRouter);
