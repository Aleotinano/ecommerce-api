# Changelog

Versiones del backend. Cada versión es un tag `vX.Y.Z` y corresponde a un deploy.
Las entradas se arman con `node scripts/checkit.js changelog <version>` y se
corrigen a mano: el borrador sale de los commits.

- **MAJOR**: cambio de API que obliga a tocar el front.
- **MINOR**: algo nuevo que el front puede usar o ignorar.
- **PATCH**: arreglos y refactors sin cambio de API.

## [Sin publicar]

Cierre del MVP de portfolio (plan en [docs/AUDIT.md](docs/AUDIT.md) §g). Va a ser la
`v1.0.0` con el deploy de la tarea 20. Resumen de lo hecho, previo al formato de
commits con trailers:

### Cambiado

- **orders**: aceptar una orden de la tienda es pasarla a producción; ya no hay paso
  de revisión ni avance automático (a7679d7).
- **Estructura**: módulos por dominio en `modules/`, compartido en `shared/` (infra,
  storage, domain, utils), patrón único de carpetas dentro de cada módulo. Caja y
  despacho congelados en `modules/_frozen`; chat, WhatsApp, page-spec y sugerencias
  en `modules/_beta`. Sin cambios de API (b0138ad, 88e06e5, 4264f70 y anteriores).

### Arreglado

- **catalog/products**: cambiar el tipo de un producto limpia las líneas de carrito
  afectadas (e8668a5).

### Agregado

- **seed:demo**: tenant `demo` para el portfolio (`pnpm seed:demo`), con reset
  nocturno que también limpia lo que cargan los visitantes.
- **auth**: modo demo (`Tenant.isDemo`). El panel de la demo pública no puede tocar
  Equipo ni Configuración ni subir archivos (`403 DEMO_READ_ONLY`), y `GET /auth/me`
  devuelve `tenant.isDemo`.
- **scripts**: `checkit.js`, chequeo de commits con resumen por módulo,
  borrador de CHANGELOG y un hook `commit-msg` que valida el formato.
- **tests**: ciclo de una orden de la tienda de punta a punta por HTTP (5e65e2c).
- **docs**: checklist E2E del ciclo de una orden (d85ca23).
