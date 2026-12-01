import { Router } from "express";
import { StoreConfigController } from "./store-config.controller.js";

export const storeConfigRouter = Router();

storeConfigRouter.get("/", StoreConfigController.get);
