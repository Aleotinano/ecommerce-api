import { CourierModel } from "./couriers.service.js";
import { OrderModel } from "../../orders/orders.service.js";
import { collectionOf } from "../../orders/lib/delivery-state.js";
import { buildMapsRoute } from "./maps-route.js";
import { buildCourierRouteLink, mapsLinkFor } from "../../orders/lib/whatsapp-link.js";
import { DEFAULTS } from "../../../config.js";

// Lo que el repartidor necesita de una entrega, y nada más: sin los items (no
// los va a leer) y sin el libro de cobros, que se consume acá mismo para dejar
// un solo número. `collect` sale de `collectionOf` —la misma cuenta con la que
// después se le toma la rendición—, así lo que el mensaje le dice que cobre es lo
// que se le va a pedir que traiga.
function routeStopView(order) {
  return {
    id: order.id,
    contactName: order.contactName,
    contactPhone: order.contactPhone,
    addressText: order.addressText,
    addressDetails: order.addressDetails,
    addressLat: order.addressLat,
    addressLng: order.addressLng,
    addressMapsUrl: order.addressMapsUrl,
    total: order.total,
    deliveryFee: order.deliveryFee,
    collect: collectionOf(order).CASH,
    mapsUrl: mapsLinkFor(order),
  };
}

export class CourierController {
  static async grantAccess(req, res, next) {
    try {
      const courier = await CourierModel.grantAccess({
        tenantId: req.tenantId,
        id: req.params.id,
        email: req.body.email,
        password: req.body.password,
      });
      return res.status(201).json({ message: `${courier.name} ya puede entrar`, courier });
    } catch (error) {
      next(error);
    }
  }

  static async setAccess(req, res, next) {
    try {
      const courier = await CourierModel.setAccess({
        tenantId: req.tenantId,
        id: req.params.id,
        isActive: req.body.isActive,
      });
      return res.json({ message: "Acceso actualizado", courier });
    } catch (error) {
      next(error);
    }
  }

  static async resetAccessPassword(req, res, next) {
    try {
      await CourierModel.resetAccessPassword({
        tenantId: req.tenantId,
        id: req.params.id,
        password: req.body.password,
      });
      return res.json({ message: "Contraseña actualizada" });
    } catch (error) {
      next(error);
    }
  }

  static async settlementPreview(req, res, next) {
    try {
      const preview = await OrderModel.previewSettlement({
        tenantId: req.tenantId,
        courierId: req.params.id,
      });
      return res.json(preview);
    } catch (error) {
      next(error);
    }
  }

  static async settle(req, res, next) {
    try {
      const { orderIds, receivedCash, note } = req.body;

      const { settlement, courier, orders } = await OrderModel.settleCourier({
        tenantId: req.tenantId,
        courierId: req.params.id,
        orderIds,
        receivedCash,
        note,
        actorId: req.user.id,
      });

      return res.status(201).json({
        message: `Rendición de ${courier.name} ingresada`,
        settlement,
        orders: orders.map((order) => ({
          id: order.id,
          status: order.status,
          paymentStatus: order.paymentStatus,
          courierSettlementId: order.courierSettlementId,
        })),
      });
    } catch (error) {
      next(error);
    }
  }

  static async getAll(req, res, next) {
    try {
      const { isActive } = req.search;
      const couriers = await CourierModel.getAll({ tenantId: req.tenantId, isActive });
      return res.json(couriers);
    } catch (error) {
      next(error);
    }
  }

  static async getById(req, res, next) {
    try {
      const { id } = req.params;
      const courier = await CourierModel.getById({ tenantId: req.tenantId, id });
      return res.json(courier);
    } catch (error) {
      next(error);
    }
  }

  static async route(req, res, next) {
    try {
      const { id } = req.params;
      const { order } = req.search ?? {};

      const {
        courier,
        stops,
        unlocated,
        origin,
        currency,
      } = await CourierModel.getRoute({ tenantId: req.tenantId, id, order });

      const stopViews = stops.map(routeStopView);
      const unlocatedViews = unlocated.map(routeStopView);

      const route = buildMapsRoute({
        origin,
        stops: stopViews,
        getCoords: (s) => ({ lat: s.addressLat, lng: s.addressLng }),
      });

      let whatsapp = null;
      try {
        whatsapp = buildCourierRouteLink({
          courier,
          stops: stopViews,
          unlocated: unlocatedViews,
          route,
          config: {
            currency,
            deliveriesUrl: courier.access?.isActive && DEFAULTS.APP_URL
              ? `${DEFAULTS.APP_URL.replace(/\/$/, "")}/dashboard/mis-envios`
              : null,
          },
        });
      } catch {
        // Best-effort, igual que el link del despacho individual: un teléfono
        // que no normaliza no puede tumbar la pantalla de reparto entera.
        whatsapp = null;
      }

      return res.json({
        courier: { id: courier.id, name: courier.name, phone: courier.phone },
        order: order ?? "nearest",
        stops: stopViews,
        unlocated: unlocatedViews,
        route,
        whatsapp,
      });
    } catch (error) {
      next(error);
    }
  }

  static async create(req, res, next) {
    try {
      const courier = await CourierModel.create({ tenantId: req.tenantId, ...req.body });
      return res.status(201).json({ message: "Repartidor creado", courier });
    } catch (error) {
      next(error);
    }
  }

  static async edit(req, res, next) {
    try {
      const { id } = req.params;
      const courier = await CourierModel.edit({ tenantId: req.tenantId, id, ...req.body });
      return res.json({ message: "Repartidor actualizado", courier });
    } catch (error) {
      next(error);
    }
  }

  static async delete(req, res, next) {
    try {
      const { id } = req.params;
      await CourierModel.delete({ tenantId: req.tenantId, id });
      return res.json({ message: "Repartidor eliminado" });
    } catch (error) {
      next(error);
    }
  }
}
