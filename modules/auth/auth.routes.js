import { Router } from "express";
import { AuthController } from "./auth.controller.js";
import { validate } from "../../shared/middleware/validate.js";
import {
  registerSchema,
  loginSchema,
  verifyEmailQuerySchema,
  resendVerificationSchema,
} from "./auth.schema.js";
import { verifyToken } from "./auth.middleware.js";
import { loginLimiter, registerLimiter, resendVerificationLimiter } from "../../shared/middleware/rateLimit.js";
import { requireOpenSignup } from "./signup.middleware.js";

export const authRouter = Router();

const validation = {
  login: validate({ body: loginSchema }),
  register: validate({ body: registerSchema }),
  verifyEmail: validate({ query: verifyEmailQuerySchema }),
  resendVerification: validate({ body: resendVerificationSchema }),
};

authRouter.post(
  "/register",
  requireOpenSignup,
  registerLimiter,
  validation.register,
  AuthController.register,
);
authRouter.post(
  "/login",
  loginLimiter,
  validation.login,
  AuthController.login,
);
authRouter.post("/demo", loginLimiter, AuthController.demoLogin);
authRouter.post("/logout", AuthController.logout);
authRouter.get("/me", verifyToken, AuthController.me);

authRouter.get(
  "/verify-email",
  validation.verifyEmail,
  AuthController.verifyEmail,
);
authRouter.post(
  "/resend-verification",
  resendVerificationLimiter,
  validation.resendVerification,
  AuthController.resendVerification,
);
