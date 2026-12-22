// Compila ./menu.json al ./catalogo.json que consumen los seeds.
//   node prisma/pastaia/build-menu.js
//
// A diferencia de punto-healthy/build-menu.js, que reorganiza la transcripción de una
// carta impresa, acá menu.json es una MATRIZ y este archivo la EXPANDE:
//
//   formatos (3)                  ->  3 productos
//   rellenos (4) x cajas (3)      -> 12 variantes por producto
//   + las salsas y las gaseosas, que son producto aparte, y las promos
//
// La gaseosa no es un eje de la pasta: va como producto aparte y se junta con la pasta en
// una promo, que fija la caja y el tamaño por eje (`allowedAttributes`).
//
// Lo que decide este archivo y menu.json no dice: `position` de cada categoría, los
// SKUs, el stock inicial y el redondeo de los precios calculados.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCE = join(HERE, "menu.json");
const OUTPUT = join(HERE, "catalogo.json");

// Prefijo de SKU del tenant, igual que "PH-" en punto-healthy y "MK-" en maikai.
const SKU_PREFIX = "PA";

// Stock inicial de cada variante NUEVA. Pastaia va en modo SHOP y con stock 0 no se
// podría comprar nada. 999 es explícitamente "no llevo control por variante": son 36
// variantes de pasta y un freezer no se lleva bien con 36 contadores separados. El
// seed NUNCA lo vuelve a pisar en corridas siguientes (ver productos.js).
const STOCK_INICIAL = 999;

// Los precios calculados se redondean a la centena: la suma de un recargo por unidad
// da números como $23.640 que nadie pone en una lista de precios.
const REDONDEO = 100;

// Tope de `description` en modules/catalog/products/products.schema.js. Se chequea acá para que el
// catálogo no se cargue con textos que después el admin no pueda guardar.
const DESCRIPCION_MAX = 600;

const sinTildes = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "");

const slug = (s) =>
  sinTildes(s)
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function buildSku(partes, taken) {
  const base = `${SKU_PREFIX}-${partes.map(slug).join("-")}`.slice(0, 60);
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  taken.add(`${base}-${n}`);
  return `${base}-${n}`;
}

// Las claves que empiezan con "_" son notas para quien edita menu.json, no datos.
const sinNotas = (obj) =>
  Object.fromEntries(Object.entries(obj ?? {}).filter(([key]) => !key.startsWith("_")));

const redondear = (n) => Math.round(n / REDONDEO) * REDONDEO;

const pesos = (n) => `$${n.toLocaleString("es-AR")}`;

/**
 * precio = base(formato, caja)
 *        + recargoRelleno * unidades  (si ese relleno tiene sobreprecio)
 *
 * Acumula en `faltantes` en vez de tirar en el primer null, para que el error final
 * liste TODO lo que hay que completar de una y no de a un dato por corrida.
 */
function resolvePrecio({ precios, formato, relleno, caja, faltantes }) {
  const base = precios.base?.[formato]?.[caja.label];
  if (base == null) {
    faltantes.add(`precios.base["${formato}"]["${caja.label}"]`);
    return null;
  }
  const recargoRelleno = (sinNotas(precios.recargoRellenoPorUnidad)[relleno] ?? 0) * caja.unidades;
  return redondear(base + recargoRelleno);
}

function buildCategorias(menu) {
  // Todas son raíces hoja: con 1-3 productos cada una un segundo nivel no aporta nada,
  // y `Categories` tiene @@unique([tenantId, name]) GLOBAL, no por padre.
  const categorias = [
    menu.pastas.categoria,
    menu.acompanamientos.categoria,
    menu.gaseosas.categoria,
    menu.promos.categoria,
  ].map(
    (spec, position) => ({
      name: spec.name,
      parent: null,
      position,
      icon: spec.icon,
      description: spec.description ?? null,
      type: spec.type ?? "PRODUCTO",
    })
  );

  for (const categoria of categorias) {
    if (!categoria.icon) {
      throw new Error(`Falta el ícono de la categoría "${categoria.name}" en menu.json.`);
    }
  }

  return categorias;
}

function buildSueltos({ grupo, eje, opcionesKey, partesSku, taken, faltantes }) {
  return grupo.productos.map((producto) => {
    const opciones = producto[opcionesKey] ?? [{ label: null, price: producto.price }];
    const variants = opciones.map((opcion, index) => {
      if (opcion.price == null) {
        faltantes.add(
          `${grupo.categoria.name}: "${producto.name}"${opcion.label ? ` ${opcion.label}` : ""}, price`
        );
      }
      return {
        sku: buildSku(opcion.label ? partesSku(producto.name, opcion.label) : [producto.name], taken),
        attributes: opcion.label ? { [eje]: opcion.label } : {},
        price: opcion.price,
        stock: STOCK_INICIAL,
        isDefault: index === 0,
      };
    });
    return {
      name: producto.name,
      category: grupo.categoria.name,
      description: producto.description ?? null,
      variants,
    };
  });
}

function buildProductos(menu, taken, faltantes) {
  const productos = [];

  for (const formato of menu.formatos) {
    const name = formato.name;
    const description = menu.descripcionTemplate.replace("{formato}", formato.name);

    if (description.length > DESCRIPCION_MAX) {
      throw new Error(
        `La descripción de "${name}" mide ${description.length} caracteres y el máximo es ${DESCRIPCION_MAX} (modules/catalog/products/products.schema.js).`
      );
    }

    const variants = [];
    for (const relleno of menu.rellenos) {
      for (const caja of menu.cajas) {
        variants.push({
          sku: buildSku([name, relleno, `x${caja.unidades}`], taken),
          attributes: { relleno, caja: caja.label },
          price: resolvePrecio({ precios: menu.precios, formato: formato.name, relleno, caja, faltantes }),
          stock: STOCK_INICIAL,
          isDefault: variants.length === 0,
        });
      }
    }

    productos.push({ name, category: menu.pastas.categoria.name, description, variants });
  }

  productos.push(
    ...buildSueltos({
      grupo: menu.acompanamientos,
      eje: "sabor",
      opcionesKey: "sabores",
      partesSku: (name, label) => [name, "sabor", label],
      taken,
      faltantes,
    }),
    ...buildSueltos({
      grupo: menu.gaseosas,
      eje: "tamano",
      opcionesKey: "tamanos",
      partesSku: (name, label) => [name, label],
      taken,
      faltantes,
    })
  );

  return productos;
}

function validarRellenosDeRecargos(menu) {
  const conocidos = new Set(menu.rellenos);
  for (const relleno of Object.keys(sinNotas(menu.precios.recargoRellenoPorUnidad))) {
    if (!conocidos.has(relleno)) {
      throw new Error(
        `precios.recargoRellenoPorUnidad tiene "${relleno}", que no está en la lista de rellenos. ` +
          `Rellenos válidos: ${menu.rellenos.join(", ")}.`
      );
    }
  }
}

function buildPromos(menu, productos) {
  const nombres = new Set(productos.map((p) => p.name));
  return menu.promos.combos.map((combo) => {
    for (const linea of combo.productos) {
      if (!nombres.has(linea.product)) {
        throw new Error(`La promo "${combo.name}" lleva "${linea.product}", que no está en el catálogo.`);
      }
      const producto = productos.find((p) => p.name === linea.product);
      const coincide = producto.variants.some((v) =>
        Object.entries(linea.fijos ?? {}).every(([key, value]) => v.attributes[key] === value)
      );
      if (!coincide) {
        throw new Error(`La promo "${combo.name}" fija ${JSON.stringify(linea.fijos)} en "${linea.product}" y ninguna variante coincide.`);
      }
    }
    return { ...combo, category: menu.promos.categoria.name };
  });
}

function imprimirGrilla(menu, productos) {
  console.log("");
  console.log("  Grilla de precios");
  const ancho = Math.max(...menu.rellenos.map((r) => r.length)) + 2;

  for (const producto of productos) {
    if (!menu.formatos.some((f) => f.name === producto.name)) continue;
    console.log(`    ${producto.name}`);
    for (const relleno of menu.rellenos) {
      const fila = menu.cajas
        .map((caja) => {
          const v = producto.variants.find(
            (x) => x.attributes.relleno === relleno && x.attributes.caja === caja.label
          );
          return pesos(v.price).padStart(11);
        })
        .join("");
      console.log(`      ${relleno.padEnd(ancho)}${fila}`);
    }
  }

  for (const { categoria } of [menu.acompanamientos, menu.gaseosas]) {
    console.log(`    ${categoria.name}`);
    for (const producto of productos.filter((p) => p.category === categoria.name)) {
      for (const v of producto.variants) {
        const label = [producto.name, ...Object.values(v.attributes)].join(" ");
        console.log(`      ${label.padEnd(ancho + 22)}${pesos(v.price).padStart(11)}`);
      }
    }
  }
}

function main() {
  const menu = JSON.parse(readFileSync(SOURCE, "utf8"));

  validarRellenosDeRecargos(menu);

  const taken = new Set();
  const faltantes = new Set();

  const categorias = buildCategorias(menu);
  const productos = buildProductos(menu, taken, faltantes);

  if (faltantes.size) {
    throw new Error(
      `Faltan ${faltantes.size} datos de precio en menu.json. No se escribe catalogo.json:\n` +
        [...faltantes]
          .sort()
          .map((f) => `  - ${f}`)
          .join("\n") +
        "\n\nSon datos de negocio: no se inventan (docs/servicios/Tenants/new-tenant-config.md §6)."
    );
  }

  const promos = buildPromos(menu, productos);

  writeFileSync(OUTPUT, `${JSON.stringify({ categorias, productos, promos }, null, 2)}\n`, "utf8");

  const variantes = productos.reduce((sum, p) => sum + p.variants.length, 0);

  console.log("catalogo.json escrito desde menu.json");
  console.log(`  ${categorias.length} categorías, todas raíces hoja`);
  console.log(
    `  ${productos.length} productos: ${menu.formatos.length} de pasta (${menu.rellenos.length} rellenos x ${menu.cajas.length} cajas) + ${productos.length - menu.formatos.length} de acompañamientos y gaseosas`
  );
  console.log(`  ${variantes} variantes, ${promos.length} promos`);
  console.log(`  stock inicial ${STOCK_INICIAL} por variante (solo al crear)`);

  imprimirGrilla(menu, productos);
}

main();
