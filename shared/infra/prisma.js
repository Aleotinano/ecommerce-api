import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../generated/prisma/index.js";
import { DEFAULTS } from "../../config.js";
import { saleUnitLabel, saleUnitStep } from "../domain/sale-unit.js";

const connectionString = DEFAULTS.DATABASE_URL;

// adaptador necesario conoxion a la bd en postgres
const adapter = new PrismaPg({ connectionString });

// `saleUnitLabel` y `saleUnitStep` viajan PLANOS al lado de `saleUnit` en todo producto
// que salga de acá: cómo se escribe la unidad y de a cuánto suma la UI.
// Se resuelve una vez en el cliente y no en cada controller porque el catálogo sale por
// siete consultas distintas (lista, por ángulo, detalle, detalle de admin, create, edit,
// assignCategory) y la octava que alguien agregue el año que viene también lo tiene que
// traer sin acordarse. Alcanza también a las lecturas ANIDADAS (`include: { product:
// true }`), que es como le llega el producto al carrito y a las órdenes.
//
// Dos cosas que esto NO arregla solo: un `select` explícito es una lista cerrada y hay
// que pedirle `saleUnit`/`saleUnitLabel` a mano, y los payloads que se arman campo por
// campo usan `saleUnitLabel()` del helper. Y una regla que no se puede violar: un
// producto leído acá no se puede reusar como `data` de un write
// (`update({ data: { ...product } })` explotaría con "Unknown arg saleUnitLabel").
const prisma = new PrismaClient({ adapter }).$extends({
  result: {
    product: {
      saleUnitLabel: {
        needs: { saleUnit: true },
        compute: (product) => saleUnitLabel(product.saleUnit),
      },
      // El salto del input y de los botones +/-: 1 para lo que se cuenta, una fracción
      // para lo que se pesa. Sale de acá y no de cada front para que el panel y la
      // tienda no armen su propia tabla y terminen sumando distinto.
      saleUnitStep: {
        needs: { saleUnit: true },
        compute: (product) => saleUnitStep(product.saleUnit),
      },
    },
  },
});

export default prisma;
