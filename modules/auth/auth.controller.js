import { UserModel } from "./users.service.js";
import { DEFAULTS } from "../../config.js";
import jwt from "jsonwebtoken";
import { isDevCrossSiteOrigin } from "../../shared/utils/origin.js";
import { permissionsOf } from "./lib/permissions.js";

const ACCESS_TOKEN_COOKIE = "access_token";
const ACCESS_TOKEN_MAX_AGE = 1000 * 60 * 60 * 8; // 8 h, igual que el JWT
const isProd = DEFAULTS.NODE_ENV === "production";

/**
 * Atributos de identidad de la cookie de sesión del panel, SIN `maxAge`: son los
 * que hay que repetir tal cual en `clearCookie`. Un Set-Cookie de borrado que no
 * los repita el browser lo descarta —cross-site, un Set-Cookie sin
 * `SameSite=None; Secure` no se acepta— y el logout deja la sesión viva.
 *
 * `SameSite=None` en producción no es una relajación gratuita, es la única opción:
 * el panel vive en un dominio (Vercel) y la API en otro (el hostname del Funnel),
 * así que TODA request del panel es cross-site. Con `Strict`, que es lo que había
 * acá, el browser no manda la cookie nunca y **el login no funciona en
 * producción** — mientras que en desarrollo anda perfecto, porque ahí los dos
 * lados son localhost y sí son el mismo site. Es el peor perfil de bug posible:
 * invisible hasta el deploy.
 *
 * En desarrollo los atributos NO son fijos: se derivan del `Origin` de cada
 * request, igual que la cookie del carrito de invitado (modules/cart/guest-cart.middleware.js).
 * `Strict` alcanza mientras el panel corra en `localhost:<puerto>` — el puerto no
 * cuenta para SameSite, así que es el mismo site que la API. Pero en cuanto el
 * panel entra desde OTRO site apuntado a la base local —el hostname del Funnel,
 * un deploy de Vercel, un subdominio de localhost— `Strict` deja de ser
 * conservador y pasa a ser un bug: el browser recibe el `Set-Cookie` del login y
 * lo descarta sin avisar. El login devuelve 200 y TODA request posterior sale 401
 * “Debés iniciar sesión”, sin un solo error que apunte a la cookie.
 *
 * `None` exige `Secure`, que sobre `http://localhost` funciona igual porque los
 * browsers tratan a localhost como contexto seguro — no hace falta TLS local.
 *
 * Lo que esto cambia: `Strict` era la defensa de CSRF de este backend — no hay
 * middleware de CSRF en ningún lado (ver shared/middleware/cors.js). Con `None` la
 * defensa pasa a ser el allowlist de `ORIGINS`: un origen no listado se come un
 * 403 en el preflight, y como la API sólo parsea JSON, un POST de formulario
 * cross-site —el único que no preflightea— no llega a ningún handler con un body
 * que se pueda leer.
 */
const accessTokenCookieAttrs = (req) => {
  const crossSite = isProd || isDevCrossSiteOrigin(req.get("origin"));

  return {
    httpOnly: true,
    secure: crossSite,
    sameSite: crossSite ? "none" : "strict",
  };
};

/**
 * Firma el JWT del panel, lo deja en la cookie y responde lo que el panel guarda
 * como sesión. Lo comparten el login con contraseña y la entrada a la demo.
 */
function startPanelSession(req, res, { user, tenant }) {
  const dataPublic = {
    username: user.username,
    role: user.role,
  };
  const tokenData = {
    id: user.id,
    username: user.username,
    role: user.role,
    email: user.email,
    tenantId: user.tenantId,
  };

  const token = jwt.sign(tokenData, DEFAULTS.SECRET_JWT_KEY, {
    expiresIn: "8h",
  });

  return res
    .cookie(ACCESS_TOKEN_COOKIE, token, {
      ...accessTokenCookieAttrs(req),
      maxAge: ACCESS_TOKEN_MAX_AGE,
    })
    .json({
      message: `Bienvenido ${dataPublic.username}`,
      // Con los permisos el panel arma el menú y elige a dónde entrar sin
      // esperar a `/auth/me`: un repartidor no tiene que ver Caja ni un frame.
      usuario: {
        ...dataPublic,
        id: user.id,
        email: user.email,
        permissions: permissionsOf(user.role),
        // El panel guarda este objeto como sesión hasta el próximo /auth/me:
        // sin tenantId, Configuración no carga justo después de entrar.
        tenantId: user.tenantId,
      },
      // `isDemo` también acá: sin él, el aviso de demo no aparece hasta recargar.
      tenant: { slug: tenant.slug, isDemo: tenant.isDemo },
    });
}

export class AuthController {
  static async register(req, res, next) {
    try {
      const { username, password, email, tenantName } = req.body;
      const { user, tenant } = await UserModel.register({
        username,
        password,
        email,
        tenantName,
      });

      return res.status(201).json({
        message:
          "Tenant y usuario registrados. Revisá tu email para verificar la cuenta.",
        usuario: {
          id: user.id,
          username: user.username,
          email: user.email,
          role: user.role,
          emailVerified: user.emailVerified,
        },
        tenant: {
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name,
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async login(req, res, next) {
    try {
      const { email, password } = req.body;
      const session = await UserModel.login({ email, password });
      return startPanelSession(req, res, session);
    } catch (error) {
      next(error);
    }
  }

  static async demoLogin(req, res, next) {
    try {
      const session = await UserModel.demoAdmin();
      return startPanelSession(req, res, session);
    } catch (error) {
      next(error);
    }
  }

  static async me(req, res, next) {
    try {
      const token = req.cookies?.access_token;
      const data = await UserModel.me({ token });

      return res.json({
        usuario: {
          id: data.id,
          username: data.username,
          email: data.email,
          role: data.role,
          // Lo que el panel puede mostrar: arma el menú y protege cada página con
          // esta lista (la misma que valida cada endpoint, modules/auth/lib/permissions.js).
          permissions: data.permissions,
          tenantId: data.tenantId,
        },
        // El panel muestra el aviso de demo y apaga lo que el server igual rechaza
        // con DEMO_READ_ONLY.
        tenant: { slug: data.tenantSlug, isDemo: data.tenantIsDemo },
      });
    } catch (error) {
      if (
        error.code === "UNAUTHORIZED" ||
        error.code === "INVALID_TOKEN" ||
        error.code === "ACCOUNT_DISABLED"
      ) {
        return res.status(401).json({ message: error.message });
      }

      return next(error);
    }
  }

  static async logout(req, res) {
    // Los atributos van repetidos a propósito: sin ellos el Set-Cookie de borrado
    // no matchea la cookie emitida en el login y la sesión sobrevive al logout.
    return res
      .clearCookie(ACCESS_TOKEN_COOKIE, accessTokenCookieAttrs(req))
      .json({ message: "Sesion cerrada" });
  }
  static async verifyEmail(req, res, next) {
    try {
      const { token } = req.search;
      const { alreadyVerified } = await UserModel.verifyEmail({ token });
      return res.json({
        message: alreadyVerified
          ? "El email ya estaba verificado"
          : "Email verificado correctamente",
        alreadyVerified,
      });
    } catch (error) {
      next(error);
    }
  }

  static async resendVerification(req, res, next) {
    try {
      const { email } = req.body;
      await UserModel.resendVerification({ email });
      return res.json({
        message:
          "Si el email existe y no está verificado, te enviamos un nuevo link.",
      });
    } catch (error) {
      next(error);
    }
  }
}
