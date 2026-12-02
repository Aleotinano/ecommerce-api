// Alta de un usuario dentro de un tenant QUE YA EXISTE, desde la consola.
//
//   node prisma/create-user.js --tenant pastaia --email juan@x.com --role STAFF
//   node prisma/create-user.js --tenant 1 --email ana@x.com --username ana --phone "264 4123456"
//   node prisma/create-user.js --tenant pastaia --list
//
// Para el PRIMER admin de un tenant nuevo no es este script: es
// `prisma/create-tenant.js`, que además crea el tenant, su fila de TenantConfig y
// la caja. Acá el tenant ya está armado y solo se suma gente.
//
// No pasa por `UserModel.registerCustomer` a propósito: ese service es el alta del
// storefront —fuerza rol CUSTOMER y manda mail de verificación— y acá hace falta
// poder crear ADMIN/STAFF. Lo que sí se reusa es todo lo que define QUÉ es un
// usuario válido: el hash de argon2, las reglas de `registerSchema` y la
// normalización de teléfono con los prefijos del tenant. Un INSERT a mano con sus
// propias reglas es exactamente lo que dejó a `prisma/admin.js` sin funcionar.
//
// El email queda verificado: el alta por consola ES la verificación, y con SMTP
// apagado (que es el caso hoy) nadie podría confirmarlo después.
//
// La contraseña NUNCA se pasa por argumento —queda en el historial del shell y en
// la lista de procesos—: o viene por USER_PASSWORD, o se genera y se imprime una
// sola vez.
import "dotenv/config";

import { randomBytes } from "node:crypto";

import prisma from "../shared/infra/prisma.js";
import { hashPassword } from "../shared/utils/password.js";
import { normalizeCustomerPhone } from "../shared/utils/phone.js";
import { registerSchema } from "../modules/auth/auth.schema.js";

const ROLES = ["ADMIN", "STAFF", "CASHIER", "COURIER", "CUSTOMER"];
const DEFAULT_ROLE = "CUSTOMER";

const USAGE = `
Alta de un usuario en un tenant existente.

  node prisma/create-user.js --tenant <slug|id> --email <email> [opciones]
  node prisma/create-user.js --tenant <slug|id> --list
  node prisma/create-user.js --list

Obligatorios:
  --tenant    Slug o id del tenant. Sin esto no se crea nada: un usuario
              siempre pertenece a una tienda.
  --email     Con esto se loguea. Único dentro del tenant.

Opcionales:
  --username  Nombre de usuario (3-20, letras/números/_). Por defecto, la parte
              del email antes del @, saneada.
  --role      ${ROLES.join(" | ")}. Por defecto "${DEFAULT_ROLE}".
  --phone     Teléfono de contacto. Se normaliza a E.164 con los prefijos del
              tenant; si es ilegible se guarda vacío y se avisa.
  --list      Lista los usuarios (de ese tenant, o de todos) y sale.

La contraseña sale de USER_PASSWORD; si no está, se genera una y se imprime.

  PowerShell:  $env:USER_PASSWORD = 'tu-clave'; node prisma/create-user.js --tenant ...
  bash:        USER_PASSWORD='tu-clave' node prisma/create-user.js --tenant ...
`;

function parseArgs(argv) {
  const args = { list: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s);
    const value = () => inline ?? argv[++i];

    switch (flag) {
      // Mismo motivo que en create-tenant.js: `pnpm ... -- --flag` deja el `--` acá.
      case "--":
        break;
      case "--list":
        args.list = true;
        break;
      case "--tenant":
        args.tenant = value();
        break;
      case "--email":
        args.email = value();
        break;
      case "--username":
        args.username = value();
        break;
      case "--role":
        args.role = value()?.toUpperCase();
        break;
      case "--phone":
        args.phone = value();
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      // `VAR=valor comando` es sintaxis de bash y no existe en PowerShell: ahí la
      // asignación llega hasta acá como argumento suelto y la contraseña "no se toma".
      case "USER_PASSWORD":
      case "ADMIN_PASSWORD":
        throw new Error(
          "USER_PASSWORD es una variable de entorno, no un argumento.\n" +
            "  PowerShell:  $env:USER_PASSWORD = 'tu-clave'; node prisma/create-user.js --tenant ...\n" +
            "  bash:        USER_PASSWORD='tu-clave' node prisma/create-user.js --tenant ...\n" +
            "  O corré el comando sin ella y usá la contraseña que genera el script."
        );
      default:
        throw new Error(`Opción desconocida: ${flag}`);
    }
  }
  return args;
}

/** 24 caracteres base64url ≈ 128 bits. Se imprime una vez y no se guarda en ningún lado. */
function generatePassword() {
  return randomBytes(18).toString("base64url");
}

/**
 * Username por defecto a partir del email: "juan.perez@x.com" → "juan_perez".
 * Puede quedar corto (un email de dos letras) y en ese caso no se inventa nada:
 * el schema lo rechaza y el mensaje pide un --username explícito.
 */
function usernameFromEmail(email) {
  return String(email).split("@")[0].replace(/[^a-zA-Z0-9_]/g, "_");
}

/** Acepta slug o id numérico: en la consola se tiene a mano uno u otro. */
async function findTenant(ref) {
  const id = Number(ref);
  const where = Number.isInteger(id) && id > 0 ? { id } : { slug: String(ref) };

  return prisma.tenant.findUnique({
    where,
    select: { id: true, slug: true, name: true, isActive: true },
  });
}

async function listUsers(tenantRef) {
  const tenant = tenantRef ? await findTenant(tenantRef) : null;
  if (tenantRef && !tenant) {
    throw new Error(`No existe el tenant "${tenantRef}". Listá los tenants con: pnpm tenant:list`);
  }

  const users = await prisma.user.findMany({
    where: tenant ? { tenantId: tenant.id } : {},
    orderBy: [{ tenantId: "asc" }, { id: "asc" }],
    select: {
      id: true,
      username: true,
      email: true,
      role: true,
      phone: true,
      emailVerified: true,
      tenant: { select: { slug: true } },
    },
  });

  if (users.length === 0) {
    console.log(
      tenant ? `\nEl tenant "${tenant.slug}" no tiene usuarios.\n` : "\nNo hay usuarios.\n"
    );
    return;
  }

  console.log("");
  for (const user of users) {
    const sinVerificar = user.emailVerified ? "" : "  (email sin verificar)";
    const phone = user.phone ? `  tel ${user.phone}` : "";
    console.log(
      `  #${user.id}  [${user.tenant.slug}]  ${user.role.padEnd(8)} ${user.username} <${user.email}>${phone}${sinVerificar}`
    );
  }
  console.log("");
}

async function createUser(args) {
  const tenant = await findTenant(args.tenant);
  if (!tenant) {
    throw new Error(`No existe el tenant "${args.tenant}". Listá los tenants con: pnpm tenant:list`);
  }

  const role = args.role ?? DEFAULT_ROLE;
  if (!ROLES.includes(role)) {
    throw new Error(`Rol inválido: "${role}". Alguno de: ${ROLES.join(", ")}`);
  }

  const generated = !process.env.USER_PASSWORD;
  const password = process.env.USER_PASSWORD || generatePassword();

  // Las mismas reglas que valida el alta por HTTP. Que sea por consola no
  // significa que pueda entrar cualquier cosa a la base. `tenantName` no se pide
  // por argumento —el tenant ya existe—, pero el schema lo exige: se le pasa el
  // nombre real del tenant, que es justamente el valor que describe.
  const input = registerSchema.parse({
    username: args.username ?? usernameFromEmail(args.email ?? ""),
    email: args.email,
    password,
    tenantName: tenant.name,
  });

  // Los dos unique son compuestos por tenant: el mismo email puede existir en
  // otra tienda. Se chequean antes para dar el motivo exacto en vez del P2002.
  const emailTaken = await prisma.user.findUnique({
    where: { tenantId_email: { tenantId: tenant.id, email: input.email } },
    select: { id: true, username: true, role: true },
  });
  if (emailTaken) {
    throw new Error(
      `El email ${input.email} ya existe en "${tenant.slug}" ` +
        `(#${emailTaken.id}, ${emailTaken.role} ${emailTaken.username}).`
    );
  }

  const usernameTaken = await prisma.user.findUnique({
    where: { tenantId_username: { tenantId: tenant.id, username: input.username } },
    select: { id: true },
  });
  if (usernameTaken) {
    throw new Error(
      `El usuario "${input.username}" ya existe en "${tenant.slug}" (#${usernameTaken.id}). ` +
        "Pasá otro con --username."
    );
  }

  // Mismos prefijos que usa el alta del storefront: sin la característica del
  // tenant, un "4123456" suelto no se puede reconstruir.
  const config = await prisma.tenantConfig.findUnique({
    where: { tenantId: tenant.id },
    select: { customerPhoneCountry: true, customerPhoneArea: true },
  });
  const phone = normalizeCustomerPhone(args.phone, {
    country: config?.customerPhoneCountry ?? "54",
    area: config?.customerPhoneArea ?? null,
  });

  const user = await prisma.user.create({
    data: {
      tenantId: tenant.id,
      username: input.username,
      email: input.email,
      password: await hashPassword(password),
      role,
      phone,
      emailVerified: true,
    },
    select: { id: true, username: true, email: true, role: true, phone: true },
  });

  console.log(`
✔ Usuario creado

  tenant      ${tenant.slug} (#${tenant.id})${tenant.isActive ? "" : "  [INACTIVO]"}
  userId      ${user.id}
  usuario     ${user.username}
  email       ${user.email}  (verificado — alta por consola)
  rol         ${user.role}
  teléfono    ${user.phone ?? "—"}
`);

  if (args.phone && !phone) {
    console.log(`  ⚠ El teléfono "${args.phone}" no se pudo normalizar y quedó vacío.
              Cargalo con la característica incluida, ej. "264 4123456".
`);
  }

  if (generated) {
    console.log(`  contraseña  ${password}
              ↑ generada al azar. No queda guardada en ningún lado: copiala ahora.
                Se puede fijar una propia con USER_PASSWORD antes del comando.
`);
  } else {
    console.log("  contraseña  la de USER_PASSWORD\n");
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.help) {
    console.log(USAGE);
    return;
  }

  if (args.list) {
    await listUsers(args.tenant);
    return;
  }

  if (!args.tenant || !args.email) {
    console.log(USAGE);
    throw new Error("Faltan --tenant y/o --email");
  }

  await createUser(args);
}

main()
  .catch((err) => {
    if (err.name === "ZodError") {
      console.error("\n✖ Datos inválidos:");
      for (const issue of err.issues) {
        console.error(`  ${issue.path.join(".") || "(raíz)"}: ${issue.message}`);
      }
      // El username puede no haberlo escrito nadie: si se derivó del email, el
      // error habla de un valor que el usuario nunca tipeó. Decir de dónde salió.
      if (err.issues.some((issue) => issue.path[0] === "username")) {
        console.error("  → si no pasaste --username, se derivó del email. Pasá uno explícito.");
      }
      console.error("");
    } else {
      console.error(`\n✖ ${err.message}\n`);
    }
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
