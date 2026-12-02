import prisma from "../shared/infra/prisma.js";

/**
 * Vacía la tabla Order de TODOS los tenants. Cascada del schema (Order →
 * OrderItem, OrderStatusHistory, OrderPayment, OrderReceipt) se encarga del
 * resto: no queda nada huérfano.
 *
 *   pnpm orders:clear -- --dry-run
 *   pnpm orders:clear
 */

async function main() {
  const dryRun = process.argv.includes("--dry-run");

  const count = await prisma.order.count();
  console.log(`Órdenes a borrar (todos los tenants): ${count}`);

  if (dryRun) {
    console.log("Dry-run: no se borró nada. Corré sin --dry-run para confirmar.");
    return;
  }

  const result = await prisma.order.deleteMany({});
  console.log(`Borradas ${result.count} órdenes (cascada: items, pagos, recibos, historial).`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
