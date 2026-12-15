import prisma from "../../shared/infra/prisma.js";
import { PANEL_ROLES, permissionsOf } from "./lib/permissions.js";
import { hashPassword, verifyPassword } from "../../shared/utils/password.js";
import { createError } from "../../shared/utils/error.js";
import { slugify, suggestSlugAlternatives } from "../../shared/utils/slug.js";
import {
  generateEmailVerificationToken,
  hashToken,
} from "../../shared/utils/tokens.js";
import { sendMail, buildVerificationEmail, isSmtpConfigured } from "../../shared/infra/mailer.js";
import { normalizeCustomerPhone } from "../../shared/utils/phone.js";
import {
  DEFAULT_TENANT_PROFILE,
  resolveProfile,
} from "../tenants/lib/tenant-profiles.js";
import { CashRegisterModel } from "../_frozen/cash-register/index.js";
import { logger } from "../../shared/infra/logger.js";
import jwt from "jsonwebtoken";
import { DEFAULTS } from "../../config.js";
import { TENANT_NAME_SELECT, tenantDisplayName } from "../tenants/lib/tenant-name.js";
import { storeUrlFor } from "../../shared/utils/store-url.js";
import { assertPanelEmailAvailable } from "../staff/staff.service.js";

const log = logger.child({ module: "users" });

const tenantSlugExists = async (slug) =>
  !!(await prisma.tenant.findUnique({
    where: { slug },
    select: { id: true },
  }));

export function buildVerifyUrl(token, { audience = "admin", tenantSlug } = {}) {
  if (audience === "customer") {
    return `${storeUrlFor(tenantSlug)}/me/verify-email?token=${encodeURIComponent(token)}`;
  }
  const base = DEFAULTS.APP_URL.replace(/\/$/, "");
  return `${base}/verify-email?token=${encodeURIComponent(token)}`;
}

async function dispatchVerificationEmail({ user, tenantName, tenantSlug, audience = "admin" }) {
  const { token, tokenHash, expiresAt } = generateEmailVerificationToken();

  await prisma.user.update({
    where: { id: user.id },
    data: {
      emailVerificationTokenHash: tokenHash,
      emailVerificationExpiresAt: expiresAt,
    },
  });

  const verifyUrl = buildVerifyUrl(token, { audience, tenantSlug });
  const { subject, html, text } = buildVerificationEmail({
    verifyUrl,
    tenantName,
  });

  try {
    await sendMail({ to: user.email, subject, html, text });
  } catch (err) {
    log.error({ err, userId: user.id }, "fallo enviando email de verificacion");
  }

  return { verifyUrl, expiresAt };
}

export const UserModel = {
  /**
   * Alta de tenant + su primer ADMIN.
   *
   * @param {string} [p.profile] perfil de flujo de venta a aplicar a la config del
   *   tenant (ver `modules/tenants/lib/tenant-profiles.js`). **No está en `registerSchema` a
   *   propósito**: es un parámetro de service, no un campo que pueda mandar un
   *   cliente HTTP — quién vende con seña y quién solo contra entrega lo decidimos
   *   nosotros, no quien se registra. Por defecto, `estandar`: todo habilitado,
   *   sin seña y **con el módulo de caja prendido**, que es lo que necesita una
   *   tienda que vende. Un tenant que no la quiera se apaga con
   *   `prisma/set-cash-register.js <slug> off`.
   * @param {boolean} [p.trusted] el alta la hace un operador desde la consola del
   *   servidor (`prisma/create-tenant.js`), no un desconocido por HTTP. Deja el
   *   email verificado y no manda el correo: pedirle que confirme su propio email
   *   a quien tiene la base de datos delante no prueba nada, y con SMTP
   *   configurado el mail saldría igual hacia una casilla que nadie mira. Mismo
   *   criterio que `profile` — parámetro de service, nunca un campo del request.
   */
  async register({
    username,
    password,
    email,
    tenantName,
    profile = DEFAULT_TENANT_PROFILE,
    trusted = false,
  }) {
    const slug = slugify(tenantName);
    // El alta solo pide el nombre de la tienda; el admin recibe un username
    // genérico. Es el primer usuario del tenant, así que "admin" siempre queda
    // libre (unicidad es por tenant: tenantId_username).
    const adminUsername = username?.trim() || "admin";

    if (await tenantSlugExists(slug)) {
      const suggestions = await suggestSlugAlternatives(slug, tenantSlugExists);
      throw createError("El tenant ya existe", "TENANT_EXISTS", 409, {
        slug,
        suggestions,
      });
    }

    // El login del panel busca el email en todas las tiendas: repetido, una de las
    // dos cuentas no podría entrar nunca. Mismo chequeo que el alta del equipo.
    await assertPanelEmailAvailable(prisma, email);

    // Antes de la transacción: un nombre de perfil inválido tiene que fallar sin
    // haber creado el tenant a medias.
    const profileValues = resolveProfile(profile);

    const hashedPassword = await hashPassword(password);
    // En dev (sin SMTP) no se puede enviar el correo, así que auto-verificamos
    // para no dejar al usuario trabado. En prod el flujo normal sigue intacto.
    // El alta por consola (`trusted`) tampoco verifica: ver el JSDoc de arriba.
    const autoVerify = trusted || !isSmtpConfigured();

    const { user, tenant } = await prisma.$transaction(async (tx) => {
      const tenant = await tx.tenant.create({
        data: { slug, name: tenantName },
      });

      const user = await tx.user.create({
        data: {
          tenantId: tenant.id,
          username: adminUsername,
          email,
          password: hashedPassword,
          role: "ADMIN",
          emailVerified: autoVerify,
        },
      });

      // Inicializa la configuración del tenant para que la pantalla de config
      // tenga un row (sino GET /tenant-config/:id devuelve 404). Los valores del
      // perfil se MATERIALIZAN acá: de ahí en adelante la fuente de verdad son
      // estas columnas, no el perfil — editar un perfil no puede cambiarle las
      // reglas de plata a un tenant que ya está vendiendo.
      await tx.tenantConfig.create({
        data: {
          tenantId: tenant.id,
          storeName: tenantName,
          ...profileValues,
        },
      });

      return { user, tenant };
    });

    // Si el perfil dejó la caja prendida, el tenant necesita el catálogo de
    // etiquetas: nacer con el módulo habilitado y la pantalla vacía es peor que no
    // tenerlo, porque el primer movimiento no se puede clasificar. Es la misma
    // función que usa `prisma/set-cash-register.js` al prender, e idempotente.
    //
    // Fuera de la transacción a propósito, y con el error tragado: la caja es un
    // accesorio del alta, y no sembrar nueve filas no puede voltear la creación de
    // un tenant que ya tiene su ADMIN. Se arregla corriendo el script.
    if (profileValues.cashRegisterEnabled) {
      try {
        await CashRegisterModel.ensureDefaultCategories({ tenantId: tenant.id });
      } catch (error) {
        log.error(
          { err: error, tenantId: tenant.id, slug },
          "No se pudieron sembrar las etiquetas de caja del tenant nuevo"
        );
      }
    }

    if (!autoVerify) {
      await dispatchVerificationEmail({ user, tenantName: tenant.name });
    }

    return { user, tenant };
  },

  /**
   * Datos de contacto guardados del cliente, para prellenar el checkout.
   * El `tenantId` va en el where —y no solo el id— por el mismo motivo que en
   * el resto del service: un id de otro tenant no puede devolver nada.
   */
  async getContactInfo({ userId, tenantId }) {
    return prisma.user.findFirst({
      where: { id: userId, tenantId },
      select: { phone: true, username: true, email: true },
    });
  },

  /**
   * Alta de un cliente del storefront.
   *
   * El teléfono es OPCIONAL en el alta aunque el tenant lo tenga en "required":
   * el momento en que se vuelve obligatorio es el checkout, que es cuando hace
   * falta poder contactar a alguien. Exigirlo acá agrega fricción al registro
   * —el punto más frágil del embudo— por un dato que todavía no se usa.
   */
  async registerCustomer({ tenantId, username, email, password, phone }) {
    const emailTaken = await prisma.user.findUnique({
      where: { tenantId_email: { tenantId, email } },
      select: { id: true },
    });
    if (emailTaken) {
      throw createError("El email ya está registrado en esta tienda", "EMAIL_EXISTS", 409);
    }

    const usernameTaken = await prisma.user.findUnique({
      where: { tenantId_username: { tenantId, username } },
      select: { id: true },
    });
    if (usernameTaken) {
      throw createError("El nombre de usuario ya está en uso", "USERNAME_EXISTS", 409);
    }

    const hashedPassword = await hashPassword(password);
    const autoVerify = !isSmtpConfigured();

    // Un teléfono ilegible se descarta en silencio en vez de cortar el alta:
    // acá todavía no se necesita, y el checkout lo vuelve a pedir (ahí sí con
    // error visible). Se normaliza con los prefijos del tenant.
    const config = await prisma.tenantConfig.findUnique({
      where: { tenantId },
      select: { customerPhoneCountry: true, customerPhoneArea: true },
    });

    const user = await prisma.user.create({
      data: {
        tenantId,
        username,
        email,
        password: hashedPassword,
        role: "CUSTOMER",
        emailVerified: autoVerify,
        phone: normalizeCustomerPhone(phone, {
          country: config?.customerPhoneCountry ?? "54",
          area: config?.customerPhoneArea ?? null,
        }),
      },
    });

    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { ...TENANT_NAME_SELECT, slug: true },
    });

    if (!autoVerify) {
      await dispatchVerificationEmail({
        user,
        tenantName: tenantDisplayName(tenant),
        tenantSlug: tenant.slug,
        audience: "customer",
      });
    }

    return { user };
  },

  async loginForTenant({ email, password, tenantId }) {
    const user = await prisma.user.findUnique({
      where: { tenantId_email: { tenantId, email } },
      include: {
        tenant: { select: { slug: true, isActive: true } },
      },
    });

    const invalidCredentials = createError(
      "Credenciales inválidas",
      "INVALID_CREDENTIALS",
      401
    );

    // Las cuentas del panel entran por /auth/login. Un token de tienda con rol de
    // staff le abría vistas de staff en rutas del storefront.
    if (!user || user.role !== "CUSTOMER" || !user.tenant || !user.tenant.isActive) {
      throw invalidCredentials;
    }

    const isValid = await verifyPassword(password, user.password);
    if (!isValid) {
      throw invalidCredentials;
    }

    // Después de la contraseña y no antes: decir «desactivada» a quien no sabe la
    // clave le confirmaría que la cuenta existe.
    if (!user.isActive) {
      throw createError("Tu cuenta está desactivada", "ACCOUNT_DISABLED", 403);
    }

    if (!user.emailVerified) {
      throw createError(
        "Debes verificar tu email antes de iniciar sesión",
        "EMAIL_NOT_VERIFIED",
        403,
        { email: user.email }
      );
    }

    return { user, tenant: { slug: user.tenant.slug } };
  },

  async login({ email, password }) {
    const user = await prisma.user.findFirst({
      where: { email, role: { in: PANEL_ROLES } },
      include: {
        tenant: { select: { slug: true, isActive: true, isDemo: true } },
      },
    });

    const invalidCredentials = createError(
      "Credenciales inválidas",
      "INVALID_CREDENTIALS",
      401
    );

    if (!user || !user.tenant || !user.tenant.isActive) {
      throw invalidCredentials;
    }

    const isValid = await verifyPassword(password, user.password);
    if (!isValid) {
      throw invalidCredentials;
    }

    // Después de la contraseña y no antes: decir «desactivada» a quien no sabe la
    // clave le confirmaría que la cuenta existe.
    if (!user.isActive) {
      throw createError("Tu cuenta está desactivada", "ACCOUNT_DISABLED", 403);
    }

    if (!user.emailVerified) {
      throw createError(
        "Debes verificar tu email antes de iniciar sesión",
        "EMAIL_NOT_VERIFIED",
        403,
        { email: user.email }
      );
    }

    return { user, tenant: { slug: user.tenant.slug, isDemo: user.tenant.isDemo } };
  },

  /**
   * El admin de la demo pública, para entrar sin contraseña. Solo existe para un
   * tenant con `isDemo`, que ya rechaza lo que podría dejar afuera a los demás
   * (permission.middleware.js): por eso no hace falta publicar la clave.
   */
  async demoAdmin() {
    const user = await prisma.user.findFirst({
      where: { role: "ADMIN", isActive: true, tenant: { isDemo: true, isActive: true } },
      orderBy: { id: "asc" },
      include: { tenant: { select: { slug: true, isDemo: true } } },
    });

    if (!user) {
      throw createError("La demo no está disponible", "DEMO_NOT_AVAILABLE", 404);
    }

    return { user, tenant: { slug: user.tenant.slug, isDemo: user.tenant.isDemo } };
  },

  async verifyEmail({ token }) {
    if (!token || typeof token !== "string") {
      throw createError("Token inválido", "INVALID_VERIFICATION_TOKEN", 400);
    }

    const tokenHash = hashToken(token);

    const user = await prisma.user.findFirst({
      where: { emailVerificationTokenHash: tokenHash },
      select: {
        id: true,
        emailVerified: true,
        emailVerificationExpiresAt: true,
      },
    });

    if (!user) {
      throw createError("Token inválido", "INVALID_VERIFICATION_TOKEN", 400);
    }

    if (user.emailVerified) {
      return { alreadyVerified: true };
    }

    if (
      !user.emailVerificationExpiresAt ||
      user.emailVerificationExpiresAt.getTime() < Date.now()
    ) {
      throw createError(
        "El token de verificación expiró",
        "VERIFICATION_TOKEN_EXPIRED",
        400
      );
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        emailVerificationTokenHash: null,
        emailVerificationExpiresAt: null,
      },
    });

    return { alreadyVerified: false };
  },

  async resendVerification({ email, tenantId }) {
    const where = tenantId
      ? { tenantId_email: { tenantId, email } }
      : undefined;

    const user = tenantId
      ? await prisma.user.findUnique({ where, include: { tenant: { select: { ...TENANT_NAME_SELECT, slug: true } } } })
      : // Sin tenant es el reenvío del panel, que busca en todos los tenants: sin el
        // filtro de rol, el primer cliente de cualquier tienda con ese email recibía el link.
        await prisma.user.findFirst({
          where: { email, role: { in: PANEL_ROLES } },
          include: { tenant: { select: TENANT_NAME_SELECT } },
        });

    if (!user || user.emailVerified) {
      return { sent: false };
    }

    await dispatchVerificationEmail({
      user,
      tenantName: tenantDisplayName(user.tenant),
      tenantSlug: user.tenant.slug,
      audience: user.role === "CUSTOMER" ? "customer" : "admin",
    });

    return { sent: true };
  },

  async me({ token }) {
    if (!token) {
      throw createError("No autenticado", "UNAUTHORIZED", 401);
    }

    let decoded;
    try {
      decoded = jwt.verify(token, DEFAULTS.SECRET_JWT_KEY);
    } catch (error) {
      throw createError("Token invalido", "INVALID_TOKEN", 401);
    }

    // El rol se lee de la base y no del token: si el admin se lo cambió, el panel
    // tiene que mostrar el menú nuevo sin esperar a que venza la sesión.
    const user = await prisma.user.findFirst({
      where: { id: decoded.id, tenantId: decoded.tenantId },
      // username y email también de la base: los del token quedan viejos si cambian.
      select: {
        username: true,
        email: true,
        role: true,
        isActive: true,
        tenant: { select: { slug: true, isDemo: true } },
      },
    });

    if (!user || !user.isActive) {
      throw createError("Tu cuenta está desactivada", "ACCOUNT_DISABLED", 401);
    }

    return {
      id: decoded.id,
      username: user.username,
      email: user.email,
      role: user.role,
      permissions: permissionsOf(user.role),
      tenantId: decoded.tenantId,
      tenantSlug: user.tenant?.slug ?? null,
      tenantIsDemo: user.tenant?.isDemo ?? false,
    };
  },
};
