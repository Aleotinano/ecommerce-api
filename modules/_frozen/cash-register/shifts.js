/**
 * Los tres turnos del día y a qué hora arranca cada uno. Módulo PURO: no toca la
 * base ni la red, así que se testea sin Postgres igual que `math.js`.
 *
 * Esto es un ROTULADOR, no un scheduler. Lo único que hace es contestar "¿qué turno
 * es a esta hora?" para presugerirlo cuando alguien abre la caja. No abre turnos, no
 * los vence, no los cierra y no bloquea ningún cobro: la caja es 100% manual (ver
 * [[Caja]]). El `schedule.js` que se borró el 2026-09-04 sí manejaba todo eso; este
 * archivo existe justamente porque el nombre del turno se puede tener sin nada de
 * aquello.
 */

/** El enum de Prisma, para validar y para recorrerlo. Ver `CashShift`. */
export const CASH_SHIFTS = ["MORNING", "AFTERNOON", "NIGHT"];

/**
 * El único lugar donde el enum se vuelve palabra. El Excel lo usa y la guía del
 * front lo copia: dos mapas separados terminan diciendo cosas distintas de la misma
 * fila. Un test verifica que cubra TODO el enum leyendo `schema.prisma`.
 */
export const SHIFT_LABELS = {
  MORNING: "matutino",
  AFTERNOON: "vespertino",
  NIGHT: "nocturno",
};

/** La clave del Json de config que corresponde a cada valor del enum. */
const CONFIG_KEYS = {
  MORNING: "morning",
  AFTERNOON: "afternoon",
  NIGHT: "night",
};

/** Cortes razonables para un comercio o un local gastronómico. */
export const DEFAULT_SHIFT_STARTS = {
  morning: "06:00",
  afternoon: "13:00",
  night: "20:00",
};

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "HH:MM" → minutos del día, o `null` si no matchea. */
export function toMinutes(value) {
  const match = HHMM.exec(String(value ?? ""));
  if (!match) return null;

  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Normaliza el Json del tenant. **Nunca lanza**: esto decide un rótulo, así que ante
 * cualquier cosa rara (null, tipo equivocado, una hora inválida, dos horas iguales)
 * cae a los defaults en vez de romper la pantalla de caja. Lo que sí rechaza un dato
 * mal formado es Zod, al escribir la config.
 */
export function parseShiftStarts(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_SHIFT_STARTS };
  }

  const parsed = {};
  const minutos = new Set();

  for (const key of Object.values(CONFIG_KEYS)) {
    const value = toMinutes(raw[key]);
    if (value == null) return { ...DEFAULT_SHIFT_STARTS };

    parsed[key] = raw[key];
    minutos.add(value);
  }

  // Dos turnos que arrancan a la misma hora hacen ambigua la pregunta "¿en qué turno
  // estamos?". Con tres inicios distintos no hay ambigüedad posible.
  if (minutos.size !== Object.keys(CONFIG_KEYS).length) {
    return { ...DEFAULT_SHIFT_STARTS };
  }

  return parsed;
}

/**
 * Qué turno es en ese momento: **el último inicio que quedó atrás**, mirando en
 * círculo. Con los defaults, a las 02:00 devuelve `NIGHT` — el nocturno arrancó a
 * las 20:00 de ayer y todavía no arrancó ninguno nuevo—, así que la medianoche no es
 * un caso especial que haya que tratar aparte.
 *
 * Sobre la hora LOCAL del server, como todo el resto de la caja (ver `toWallClock`
 * en shared/utils/xlsx.js y la deuda de timezone por tenant en [[Estadísticas]]).
 */
export function shiftAt(date = new Date(), starts = DEFAULT_SHIFT_STARTS) {
  const config = parseShiftStarts(starts);
  const ahora = date.getHours() * 60 + date.getMinutes();

  const inicios = CASH_SHIFTS.map((shift) => ({
    shift,
    minutos: toMinutes(config[CONFIG_KEYS[shift]]),
  })).sort((a, b) => a.minutos - b.minutos);

  let actual = null;
  for (const inicio of inicios) {
    if (inicio.minutos <= ahora) actual = inicio.shift;
  }

  // Antes del primer inicio del día seguimos en el turno que arrancó ayer, que es el
  // último de la lista. Esto es lo que hace que el círculo cierre.
  return actual ?? inicios[inicios.length - 1].shift;
}

/** El nombre visible del turno, o `null` en los anteriores a la columna. */
export function shiftLabel(shift) {
  return SHIFT_LABELS[shift] ?? null;
}
