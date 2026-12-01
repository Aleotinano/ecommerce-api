import { Router } from "express";
import { usersController } from "./auth.controller.js";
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

export const usersRouter = Router();

const validation = {
  login: validate({ body: loginSchema }),
  register: validate({ body: registerSchema }),
  verifyEmail: validate({ query: verifyEmailQuerySchema }),
  resendVerification: validate({ body: resendVerificationSchema }),
};

usersRouter.post(
  "/register",
  requireOpenSignup,
  registerLimiter,
  validation.register,
  usersController.register,
);
usersRouter.post(
  "/login",
  loginLimiter,
  validation.login,
  usersController.login,
);
usersRouter.post("/logout", usersController.logout);
usersRouter.get("/me", verifyToken, usersController.me);

usersRouter.get(
  "/verify-email",
  validation.verifyEmail,
  usersController.verifyEmail,
);
usersRouter.post(
  "/resend-verification",
  resendVerificationLimiter,
  validation.resendVerification,
  usersController.resendVerification,
);
