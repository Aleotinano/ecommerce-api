import "dotenv/config";

import express from "express";
import helmet from "helmet";
import compression from "compression";
import cookieParser from "cookie-parser";

import { DEFAULTS } from "./config.js";
import { logger } from "./shared/infra/logger.js";
import { httpLogger } from "./shared/middleware/httpLogger.js";
import prisma from "./shared/infra/prisma.js";
import { closeRedis } from "./shared/infra/redis.js";

// Middlewares globales
import { errorHandler, notFoundHandler } from "./shared/middleware/errorHandler.js";
import { middleWare } from "./shared/middleware/cors.js";
import { logProxyChainOnce } from "./shared/middleware/proxyChain.js";
import {
  generalLimiter,
  ssrReadLimiter,
  browserReadLimiter,
} from "./shared/middleware/rateLimit.js";
import {
  requireBetaModules,
  requireCashDeliveryModules,
} from "./shared/middleware/betaModules.js";

// Módulos del MVP: panel
import { authRouter } from "./modules/auth/auth.routes.js";
import { staffRouter } from "./modules/staff/staff.routes.js";
import { tenantConfigRouter } from "./modules/tenants/tenant-config.routes.js";
import { tenantAttributesRouter } from "./modules/tenants/tenant-attributes.routes.js";
import { productsRouter } from "./modules/catalog/products/products.routes.js";
import { variantsRouter } from "./modules/catalog/products/variants.routes.js";
import { categoriesRouter } from "./modules/catalog/categories/categories.routes.js";
import { discountsRouter } from "./modules/catalog/discounts/discounts.routes.js";
import { ordersRouter } from "./modules/orders/orders.routes.js";
import { orderStatusesRouter } from "./modules/orders/order-statuses.routes.js";
import { shippingRouter } from "./modules/shipping/shipping.routes.js";
import { mercadopagoRouter } from "./modules/payments/mercadopago.routes.js";
import { movementsRouter } from "./modules/payments/movements/movements.routes.js";
import { statsRouter } from "./modules/stats/stats.routes.js";

// Módulos del MVP: tienda (monta su propio árbol bajo /store)
import { storeRouter } from "./modules/storefront/store.routes.js";

// Congelados (CASH_DELIVERY_MODULES)
import { cashRegisterRouter } from "./modules/_frozen/cash-register/cash-register.routes.js";
import { couriersRouter } from "./modules/_frozen/dispatch/couriers.routes.js";
import { deliveryRunsRouter } from "./modules/_frozen/dispatch/delivery-runs.routes.js";
import { myDeliveriesRouter } from "./modules/_frozen/dispatch/my-deliveries.routes.js";

// Beta (BETA_MODULES) y webhooks
import { contentSuggestionsRouter } from "./modules/_beta/content-suggestions/content-suggestions.routes.js";
import { pageSpecRouter } from "./modules/_beta/page-spec/page-spec.routes.js";
import { whatsappWebhookRouter } from "./modules/_beta/whatsapp/whatsapp.routes.js";

const PORT = DEFAULTS.PORT || 3001;
const app = express();

// Cuántos proxies hay adelante (0 en local, 1 detrás del Funnel del deploy). Sin
// esto `req.ip` es la IP del proxy y no la del visitante: los rate limiters
// dejan de discriminar y un solo balde compartido tira 429 a toda la tienda.
// Ver shared/schemas/env.schema.js -> TRUST_PROXY y docs/DEPLOY.md.
app.set("trust proxy", DEFAULTS.TRUST_PROXY);

// Una línea por proceso con la cadena de proxies tal como llega, para poder
// confirmar el valor de arriba contra el deploy real en vez de suponerlo.
app.use(logProxyChainOnce);

app.use(helmet());
app.use(middleWare());

// Webhook de WhatsApp: montado ANTES del express.json global porque valida la
// firma sobre el RAW body (el router parsea con su propio verify -> req.rawBody).
app.use("/webhooks/whatsapp", whatsappWebhookRouter);

// El borde de una zona de envío no entra en los 10kb del resto.
app.use("/delivery/zones", express.json({ limit: "300kb" }));
app.use(express.json({ limit: "10kb" }));
app.use(cookieParser());
app.use(compression());
app.use(httpLogger);

app.use(generalLimiter);

app.use("/orders", ordersRouter);
// La consume el SSR del storefront (ver shared/middleware/rateLimit.js -> SSR_PATHS), así
// que no puede compartir el balde por IP del limiter general. Dos techos según quién
// llame: máquina (una tienda entera agregada) o browser (una persona).
app.use(
  "/order-statuses",
  ssrReadLimiter,
  browserReadLimiter,
  orderStatusesRouter,
);
app.use("/products", productsRouter);
app.use("/variants", variantsRouter);
app.use("/categories", categoriesRouter);
// La ruta sigue siendo /promos: es la que llama el panel. Se renombra con el front.
app.use("/promos", discountsRouter);
app.use("/staff", staffRouter);
app.use("/mercadopago", mercadopagoRouter);
app.use("/stats", statsRouter);
// Caja y despacho, congelados para el MVP (ver CASH_DELIVERY_MODULES). `/delivery` no:
// es la tarifa de envío.
app.use("/cash-register", requireCashDeliveryModules, cashRegisterRouter);
app.use("/delivery", shippingRouter);
app.use("/couriers", requireCashDeliveryModules, couriersRouter);
app.use("/delivery-runs", requireCashDeliveryModules, deliveryRunsRouter);
app.use("/me", requireCashDeliveryModules, myDeliveriesRouter);
app.use("/movements", movementsRouter);
// Módulos beta: terminados, pero todavía no se ofrecen. Con `BETA_MODULES` indefinido
app.use("/content-suggestions", requireBetaModules, contentSuggestionsRouter);
app.use("/page-spec", requireBetaModules, pageSpecRouter);
app.use("/auth", authRouter);
app.use("/tenant-config", tenantConfigRouter);
app.use("/tenant-attributes", tenantAttributesRouter);
app.use("/store", storeRouter);

app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});

// Manejo de errores \\
app.use(notFoundHandler);
app.use(errorHandler);

export { app };

if (DEFAULTS.NODE_ENV !== "test") {
  // Express 5 también llama a este callback si `listen` falla (puerto ocupado): sin
  // mirar el error, el proceso queda vivo por Redis y parece que levantó.
  const server = app.listen(PORT, (err) => {
    if (err) {
      logger.fatal({ err, port: PORT }, "server failed to listen");
      process.exit(1);
    }
    logger.info({ port: PORT }, "server listening");
  });

  const shutdown = async (signal) => {
    logger.info({ signal }, "shutting down");
    server.close(() => process.exit(0));
    await prisma.$disconnect();
    await closeRedis();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
