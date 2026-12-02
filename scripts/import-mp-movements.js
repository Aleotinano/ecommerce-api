import prisma from "../shared/infra/prisma.js";
import { logger } from "../shared/infra/logger.js";
import { importMovements } from "../modules/payments/movements/use-cases/import.js";

/**
 * Trae las transferencias nuevas de Mercado Pago de cada tenant con cuenta
 * conectada. Va en el crontab del host cada 2 minutos (ver docs/DEPLOY.md §9).
 *
 * **Es un script, no un job del proceso**, por lo mismo que scripts/purge-receipts.js:
 * el proyecto no tiene scheduler a propósito.
 *
 * Es idempotente: la clave única del movimiento hace que dos corridas solapadas
 * —o una corrida y el botón "Actualizar" de la bandeja— no dupliquen nada. Un
 * tenant que falla no frena a los demás.
 *
 *   pnpm movements:import
 *   pnpm movements:import -- --tenant=pastaia
 *   pnpm movements:import -- --dry-run
 */

const log = logger.child({ module: "import-mp-movements" });

function parseArgs(argv) {
  const tenantArg = argv.find((arg) => arg.startsWith("--tenant="));
  return {
    slug: tenantArg ? tenantArg.split("=")[1] : null,
    dryRun: argv.includes("--dry-run"),
  };
}

async function main() {
  const { slug, dryRun } = parseArgs(process.argv.slice(2));

  const configs = await prisma.tenantConfig.findMany({
    where: {
      mercadoPagoUserId: { not: null },
      tenant: { isActive: true, ...(slug && { slug }) },
    },
    select: { tenantId: true, tenant: { select: { slug: true } } },
  });

  if (slug && configs.length === 0) {
    throw new Error(`El tenant "${slug}" no existe, está inactivo o no tiene cuenta de MP conectada`);
  }

  let failures = 0;

  for (const { tenantId, tenant } of configs) {
    try {
      const result = await importMovements({ tenantId, dryRun });

      if (dryRun) {
        log.info(
          {
            tenant: tenant.slug,
            fetched: result.fetched,
            matched: result.matched,
            movements: result.movements.map(({ externalId, amount, receivedAt, payerName }) => ({
              externalId,
              amount,
              receivedAt,
              payerName,
            })),
          },
          "[dry-run] movimientos que se importarían (no se tocó nada)"
        );
      } else if (result.created > 0) {
        // Solo se loguea cuando entra algo: cada 2 minutos, el "0 nuevos" es ruido
        // que empuja lo útil fuera de la rotación.
        log.info({ tenant: tenant.slug, ...result }, "movimientos importados");
      }
    } catch (error) {
      failures += 1;
      log.error(
        { err: error, code: error.code, tenant: tenant.slug },
        "no se pudieron importar los movimientos del tenant"
      );
    }
  }

  if (failures > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    log.error({ err: error }, "la importación de movimientos falló");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
