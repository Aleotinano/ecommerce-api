import { Router } from "express";
import { StoreAuthController } from "./store-auth.controller.js";
import { validate } from "../../shared/middleware/validate.js";
import { customerRegisterSchema } from "./store-auth.schema.js";
import {
  loginSchema,
  verifyEmailQuerySchema,
  resendVerificationSchema,
} from "./auth.schema.js";
import { verifyStoreToken } from "./auth.middleware.js";
import { loginLimiter, registerLimiter, resendVerificationLimiter } from "../../shared/middleware/rateLimit.js";
import { requireOpenSignup } from "./signup.middleware.js";

export const storeAuthRouter = Router();

storeAuthRouter.post(
  "/register",
  // Producción no usa cuentas de cliente (se compra como invitado): mismo cierre
  // que el alta de tiendas hasta que haya SMTP.
  requireOpenSignup,
  registerLimiter,
  validate({ body: customerRegisterSchema }),
  StoreAuthController.register
);

storeAuthRouter.post(
  "/login",
  loginLimiter,
  validate({ body: loginSchema }),
  StoreAuthController.login
);

storeAuthRouter.post("/logout", StoreAuthController.logout);

storeAuthRouter.get("/me", verifyStoreToken, StoreAuthController.me);

storeAuthRouter.get(
  "/verify-email",
  validate({ query: verifyEmailQuerySchema }),
  StoreAuthController.verifyEmail
);

storeAuthRouter.post(
  "/resend-verification",
  resendVerificationLimiter,
  validate({ body: resendVerificationSchema }),
  StoreAuthController.resendVerification
);
