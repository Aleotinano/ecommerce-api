import "dotenv/config";

import { parseOriginList } from "./shared/utils/origin.js";
import { envSchema } from "./shared/schemas/env.schema.js";

const env = envSchema.parse(process.env);

// Express acepta en `trust proxy` un número de saltos, un booleano o una lista de
// IPs/CIDRs. La env var es siempre string, así que se devuelve al tipo que
// corresponde: "2" -> 2, "true" -> true, "loopback" -> "loopback".
const parseTrustProxy = (raw) => {
  if (raw === "true") return true;
  if (raw === "false") return false;
  const hops = Number(raw);
  return Number.isInteger(hops) && hops >= 0 ? hops : raw;
};

export const DEFAULTS = {
  PORT: env.PORT,
  TRUST_PROXY: parseTrustProxy(env.TRUST_PROXY),
  SECRET_JWT_KEY: env.SECRET_JWT_KEY,
  NODE_ENV: env.NODE_ENV,
  BETA_MODULES: env.BETA_MODULES,
  CASH_DELIVERY_MODULES: env.CASH_DELIVERY_MODULES,
  ORIGINS: parseOriginList(env.ORIGINS),
  SSR_SHARED_SECRET: env.SSR_SHARED_SECRET?.trim() || undefined,
  BASE_URL: env.BASE_URL,
  APP_URL: env.APP_URL || env.BASE_URL,
  STORE_APP_URL: env.STORE_APP_URL || "http://localhost:3000",
  DATABASE_URL: env.DATABASE_URL,
  CLOUDINARY_FOLDER: env.CLOUDINARY_FOLDER,
  SALT_ROUNDS: 10,
  LIMIT: 10,
  OFFSET: 0,
  SMTP: {
    HOST: env.SMTP_HOST,
    PORT: env.SMTP_PORT,
    USER: env.SMTP_USER,
    PASS: env.SMTP_PASS,
    SECURE: env.SMTP_SECURE ?? false,
    FROM: env.MAIL_FROM || "no-reply@localhost",
  },
  ALLOW_SIGNUP: env.ALLOW_SIGNUP ?? false,
  MERCADOPAGO_OAUTH: {
    CLIENT_ID: env.MERCADOPAGO_CLIENT_ID,
    CLIENT_SECRET: env.MERCADOPAGO_CLIENT_SECRET,
  },
  LOG_LEVEL:
    env.LOG_LEVEL || (env.NODE_ENV === "production" ? "info" : "debug"),
  REDIS_URL: env.REDIS_URL,
  CACHE_ENABLED: env.CACHE_ENABLED === true,
  LLM: {
    PROVIDER: env.LLM_PROVIDER,
    ANTHROPIC: {
      API_KEY: env.ANTHROPIC_API_KEY,
      MODEL: env.ANTHROPIC_MODEL,
      BASE_URL: env.ANTHROPIC_BASE_URL,
    },
    GEMINI: {
      API_KEY: env.GEMINI_API_KEY,
      MODEL: env.GEMINI_MODEL,
      THINKING_BUDGET: env.GEMINI_THINKING_BUDGET,
    },
  },
  CHAT: {
    DAILY_LIMIT: env.CHAT_DAILY_LIMIT,
  },
  WHATSAPP: {
    VERIFY_TOKEN: env.WHATSAPP_VERIFY_TOKEN,
    APP_SECRET: env.WHATSAPP_APP_SECRET,
    ACCESS_TOKEN: env.WHATSAPP_ACCESS_TOKEN,
    PHONE_NUMBER_ID: env.WHATSAPP_PHONE_NUMBER_ID,
    GRAPH_API_VERSION: env.WHATSAPP_GRAPH_API_VERSION,
    TOKEN_ENC_KEY: env.WHATSAPP_TOKEN_ENC_KEY,
  },
};
