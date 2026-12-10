import prisma from "../shared/infra/prisma.js";
import { logger } from "../shared/infra/logger.js";
import { expireStaleOrders } from "../modules/orders/use-cases/expire.js";

/**
 * Cancela los pedidos de la tienda que nadie aceptó dentro del
 * vencimiento de su tenant (`TenantConfig.orderExpiryHours`, 24 h por defecto).
 *
 * Va al cron del host, igual que la purga de comprobantes: o está en el crontab
 * o no está, y no hay un job escondido dentro del server.
 *
 *   pnpm orders:expire
 *   pnpm orders:expire -- --dry-run
 */

const log = logger.child({ module: "expire-orders" });

async function main() {
  const dryRun = process.argv.slice(2).includes("--dry-run");
  const result = await expireStaleOrders({ dryRun });

  // Corre cada 15 minutos: sin este corte el log crece con cada corrida vacía.
  if (!dryRun && result.found === 0) return;

  log.info(
    { dryRun, ...result },
    dryRun
      ? "[dry-run] pedidos que se vencerían (no se tocó nada)"
      : result.failed.length
        ? "vencimiento terminado CON FALLOS: se reintentan en la próxima corrida"
        : "vencimiento terminado"
  );
}

main()
  .catch((error) => {
    log.error({ err: error }, "el vencimiento de pedidos falló");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
