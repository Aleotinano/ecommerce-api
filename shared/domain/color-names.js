/**
 * Los colores que se reconocen por su nombre. El admin ofrece la misma paleta
 * (`packages/shared/lib/color.ts`).
 */
export const COLOR_PALETTE = [
  { name: "Rojo", hex: "#ef4444" },
  { name: "Azul", hex: "#3b82f6" },
  { name: "Celeste", hex: "#7dd3fc" },
  { name: "Verde", hex: "#22c55e" },
  { name: "Negro", hex: "#111827" },
  { name: "Blanco", hex: "#f9fafb" },
  { name: "Gris", hex: "#9ca3af" },
  { name: "Amarillo", hex: "#eab308" },
  { name: "Naranja", hex: "#f97316" },
  { name: "Rosa", hex: "#ec4899" },
  { name: "Violeta", hex: "#8b5cf6" },
  { name: "Marrón", hex: "#92400e" },
  { name: "Beige", hex: "#e7d8c0" },
];

export const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** «#FFF» y «#ffffff» son el mismo tono. `null` si no es un hex. */
export function normalizeHex(value) {
  if (!HEX_COLOR_REGEX.test(value ?? "")) return null;
  const digits = value.slice(1).toLowerCase();
  return `#${digits.length === 3 ? [...digits].map((digit) => digit + digit).join("") : digits}`;
}
