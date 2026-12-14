// Simulador del bot de WhatsApp en la terminal, contra la base y el Redis locales.
//
//   pnpm bot:chat <slug> [--tel 5492640000000] [--nombre Juan] [--modelo gemini-2.5-flash-lite] [--pensamiento 0]
//   pnpm bot:chat prueba
//
// Entra por `WhatsappModel.handleMessage`, el mismo camino que un mensaje real
// (rate-limit, historial en Redis, LLM, `createDraftOrder`); solo la respuesta se
// imprime en vez de mandarse a Meta. Cada turno gasta tokens reales de Gemini, y
// se muestran con su costo para medir cuánto sale una conversación.
//
// Comandos: /reset borra el historial de este teléfono, /salir termina.
import "dotenv/config";
import readline from "node:readline";
import { stdin, stdout } from "node:process";

process.env.LOG_LEVEL = "warn";

const argValue = (flag) => {
  const i = process.argv.indexOf(flag);
  return i > -1 ? process.argv[i + 1] : undefined;
};

// Antes de cargar config.js, que lee el entorno una sola vez: así se comparan
// modelos sin tocar el .env.
if (argValue("--modelo")) process.env.GEMINI_MODEL = argValue("--modelo");
if (argValue("--pensamiento")) process.env.GEMINI_THINKING_BUDGET = argValue("--pensamiento");

const { default: prisma } = await import("../shared/infra/prisma.js");
const { getRedis, closeRedis } = await import("../shared/infra/redis.js");
const { tenantNs } = await import("../shared/infra/cache.js");
const { DEFAULTS } = await import("../config.js");
const { WhatsappModel } = await import("../modules/_beta/whatsapp/index.js");

// USD por millón de tokens (entrada, salida). Verificado el 14/12/2026 en
// ai.google.dev/gemini-api/docs/pricing; si el modelo no está, el costo no se muestra.
const PRICES = {
  "gemini-2.5-flash": [0.3, 2.5],
  "gemini-3.1-flash-lite": [0.25, 1.5],
  "gemini-3.5-flash-lite": [0.3, 2.5],
};

const slug = process.argv[2];
if (!slug || slug.startsWith("--")) {
  console.log("Uso: pnpm bot:chat <slug> [--tel 5492640000000] [--nombre Juan]");
  process.exit(1);
}
const waId = argValue("--tel") ?? "5490000000000";
const profileName = argValue("--nombre") ?? "Cliente de prueba";

const tenant = await prisma.tenant.findUnique({ where: { slug }, select: { id: true, name: true } });
if (!tenant) {
  console.log(`No existe el comercio "${slug}".`);
  process.exit(1);
}

const model = DEFAULTS.LLM.PROVIDER === "gemini" ? DEFAULTS.LLM.GEMINI.MODEL : DEFAULTS.LLM.PROVIDER;
const price = PRICES[model];
const costOf = ({ inputTokens, outputTokens }) =>
  price ? (inputTokens * price[0] + outputTokens * price[1]) / 1e6 : null;
const usd = (n) => (n == null ? "?" : `US$ ${n.toFixed(4)}`);

const total = { calls: 0, inputTokens: 0, outputTokens: 0 };

const thinking = DEFAULTS.LLM.GEMINI.THINKING_BUDGET;
console.log(
  `Bot de ${tenant.name} (${slug}) · modelo ${model}` +
    (thinking != null ? ` · pensamiento ${thinking}` : "") +
    ` · teléfono ${waId}`
);
console.log("Escribí como cliente. /reset borra el historial, /salir termina.\n");

const rl = readline.createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY });
const ask = () => stdout.write("Vos: ");

const handleLine = async (text) => {
  if (!text) return;
  if (text === "/reset") {
    await getRedis()?.del(`${tenantNs(tenant.id)}:wa:hist:${waId}`);
    console.log("(historial borrado)\n");
    return;
  }

  let result;
  try {
    result = await WhatsappModel.handleMessage({
      tenantId: tenant.id,
      waId,
      text,
      profileName,
      send: async (reply) => {
        console.log(`\nBot: ${reply}\n`);
        return true;
      },
    });
  } catch (err) {
    console.log(`(error: ${err.message})\n`);
    return;
  }
  if (!result) {
    console.log("(mensaje descartado por el límite de mensajes por minuto)\n");
    return;
  }

  const { usage } = result;
  total.calls += usage.calls;
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
  console.log(
    `  [${usage.calls} llamadas · ${usage.inputTokens} entrada · ${usage.outputTokens} salida · ${usd(costOf(usage))}` +
      ` | charla: ${total.calls} llamadas · ${usd(costOf(total))}]\n`
  );
};

ask();
for await (const line of rl) {
  const text = line.trim();
  // Con la entrada por pipe (un guion de prueba) la terminal no hace eco.
  if (!stdin.isTTY) console.log(text);
  if (text === "/salir") break;
  await handleLine(text);
  ask();
}

rl.close();
console.log(
  `Total: ${total.calls} llamadas · ${total.inputTokens} tokens de entrada · ` +
    `${total.outputTokens} de salida · ${usd(costOf(total))}`
);
await closeRedis();
await prisma.$disconnect();
