// Renueva los tokens de Mercado Pago conectados por OAuth que vencen en menos de 30
// días. Lo corre el cron del host una vez por día (docs/DEPLOY.md §9).
//
//   pnpm mp:refresh-tokens
import prisma from "../shared/infra/prisma.js";
import { MercadoPagoOAuthModel } from "../modules/payments/oauth.service.js";

try {
  const summary = await MercadoPagoOAuthModel.refreshExpiring();
  if (summary.renewed || summary.disconnected || summary.failed) {
    console.log(
      `MP: ${summary.renewed} renovados, ${summary.disconnected} desconectados, ${summary.failed} con error`
    );
  }
  process.exitCode = summary.failed ? 1 : 0;
} finally {
  await prisma.$disconnect();
}
