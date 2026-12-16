/**
 * Cuánto tarda el local en tener listo un pedido, y para qué día queda.
 *
 * Puro y sin DB, como `price.js`. "Listo" no es "entregado": el reparto no se promete.
 * Una duración es `{ value, unit }`; `null` es "el local no lo dijo" y 0 es "en el
 * momento", que son cosas distintas. `DAYS` son días de TRABAJO del comercio.
 */
export const PREP_TIME_UNITS = ["MINUTES", "HOURS", "DAYS"];

export const PREP_TIME_MAX = 365;

/** Los días como los da `Date.getDay()`: 0 es domingo. */
export const ALL_WORK_DAYS = [0, 1, 2, 3, 4, 5, 6];

const UNIT_MINUTES = { MINUTES: 1, HOURS: 60, DAYS: 24 * 60 };

const ROUND_TO_MINUTES = 5;

const pad = (n) => String(n).padStart(2, "0");

const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** La duración guardada en una fila (`Product`, `TenantConfig` u `Order`). */
export function prepTimeOf(row) {
  if (row?.prepTimeValue == null || !row.prepTimeUnit) return null;
  return { value: row.prepTimeValue, unit: row.prepTimeUnit };
}

const toMinutes = ({ value, unit }) => value * UNIT_MINUTES[unit];

const longest = (times) =>
  times.reduce((max, time) => (toMinutes(time) > toMinutes(max) ? time : max));

function linePrepTime({ product, components = [] }, general) {
  const own = prepTimeOf(product);

  if (product.type !== "COMBO" || components.length === 0) return own ?? general;

  // El tiempo cargado en el combo le gana al general del comercio, pero no al propio
  // de un componente que tarda más: sin ese producto el combo no está listo.
  if (own) return longest([own, ...components.map(prepTimeOf).filter(Boolean)]);

  const times = components.map((component) => prepTimeOf(component) ?? general);
  return times.some((time) => time == null) ? null : longest(times);
}

/**
 * El tiempo de un pedido entero: el más largo de sus líneas. Si a una le falta el dato
 * devuelve `null` en vez de prometer con lo que se sabe. Los servicios no cuentan: ya
 * tienen su turno.
 *
 * @param {Array<{ product: object, components?: object[] }>} lines
 * @param {{ value: number, unit: string }|null} general el del comercio
 */
export function resolvePrepTime(lines, general) {
  const times = lines
    .filter(({ product }) => product.type !== "SERVICIO")
    .map((line) => linePrepTime(line, general));

  if (times.length === 0 || times.some((time) => time == null)) return null;
  return longest(times);
}

/**
 * Para cuándo queda listo algo que se empieza a preparar en `now`. En minutos u horas
 * lleva hora; en días solo el día, porque una hora sería inventada.
 *
 * @returns {{ date: string, time: string|null }|null}
 */
export function estimateReady(prepTime, { workDays = ALL_WORK_DAYS, now = new Date() } = {}) {
  if (!prepTime) return null;
  if (prepTime.value === 0) return { date: localDate(now), time: null };

  const isWorkDay = (d) => workDays.includes(d.getDay());
  const ready = new Date(now);

  if (prepTime.unit === "DAYS") {
    if (!workDays.length) return null;
    for (let left = prepTime.value; left > 0; ) {
      ready.setDate(ready.getDate() + 1);
      if (isWorkDay(ready)) left -= 1;
    }
    return { date: localDate(ready), time: null };
  }

  ready.setMinutes(ready.getMinutes() + toMinutes(prepTime));
  ready.setMinutes(Math.ceil(ready.getMinutes() / ROUND_TO_MINUTES) * ROUND_TO_MINUTES, 0, 0);

  // Si termina hoy vale aunque hoy no sea día de trabajo: alguien lo está preparando.
  while (workDays.length && localDate(ready) !== localDate(now) && !isWorkDay(ready)) {
    ready.setDate(ready.getDate() + 1);
  }

  return { date: localDate(ready), time: localTime(ready) };
}

export function isPastReady({ date, time }, now = new Date()) {
  const today = localDate(now);
  if (date !== today) return date < today;
  return time != null && time < localTime(now);
}

/** Las columnas de `Order` para una fecha pública, o para borrarla. */
export function readyColumns(ready) {
  return {
    estimatedReadyDate: ready ? new Date(`${ready.date}T00:00:00.000Z`) : null,
    estimatedReadyTime: ready?.time ?? null,
  };
}

/**
 * La fecha de un pedido en su forma pública. `late` solo mientras se está preparando:
 * una vez listo, haberse pasado ya no le sirve a nadie.
 */
export function estimatedReadyOf(order, now = new Date()) {
  if (!order?.estimatedReadyDate) return null;
  const ready = {
    date: order.estimatedReadyDate.toISOString().slice(0, 10),
    time: order.estimatedReadyTime ?? null,
  };
  return { ...ready, late: order.status === "PROCESSING" && isPastReady(ready, now) };
}
