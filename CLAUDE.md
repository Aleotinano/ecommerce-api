# CLAUDE.md

Backend Express + Prisma + Redis de una tienda multi-tenant. El front (panel y
storefront) vive en **otro repo**: este es backend puro.

## Antes de proponer o empezar trabajo

1. Ponerse al día: `node scripts/checkit.js resumen` (qué cambió
   desde la última versión, por módulo) y la sección "Sin publicar" de
   [CHANGELOG.md](CHANGELOG.md).
2. Ver qué sigue en el plan de [docs/AUDIT.md](docs/AUDIT.md) §g.
3. **Buscar antes de construir.** Grep del concepto (nombre de dominio, código de
   error, ruta) en `modules/`, `shared/`, incluidos `modules/_frozen` y
   `modules/_beta`. Si ya existe, se extiende o se reusa; no se reescribe ni se
   arma una segunda versión al lado.

## Alcance

- **Se cierra la app, no se agregan features.** Ante la duda se recorta. Nada de
  abstracciones, flags ni configuraciones "por si acaso": el cambio mínimo que
  resuelve lo pedido.
- `modules/_frozen` (caja, despacho) y `modules/_beta` (chat, WhatsApp, page-spec,
  sugerencias) no se tocan salvo pedido explícito.
- Si algo que no se pidió aparece roto, se anota como pendiente y no se arregla en
  el mismo cambio.

## Código

- Comentarios solo para el **porqué**; nada que repita lo que la línea ya dice.
- Patrón de carpetas por módulo: ver [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- Errores HTTP con forma `{ error: { code, message } }`.
- `pnpm test` (vitest) y `pnpm lint` antes de commitear. `tests/routes-snapshot`
  cambia solo si cambió la API: eso se declara en el commit.

## Base de datos

- `pnpm seed` hace **TRUNCATE completo**: avisar antes de correrlo.
- Los seeds por tenant (`prisma/<tenant>/index.js`, `pnpm seed:demo`) son
  idempotentes y solo tocan su tenant.

## Git

- Commitear solo cuando se pide, y solo los archivos propios del cambio (nunca los
  `docs/Revision-semanal-*.md`).
- Formato de commit, versiones y CHANGELOG: skill `checkit` (compartida con el front)
  y [checkit.md](checkit.md), con lo propio de este repo. En corto: `tipo(módulo): título`, el porqué
  en el cuerpo y los trailers `Modules:`, `API:` (y `Task:` si hay) juntos al final.
- El hook `.githooks/commit-msg` rechaza el commit que no cumple el formato. Se
  activa una vez por clon con `git config core.hooksPath .githooks`. Si rechaza, se
  corrige el mensaje: nunca `--no-verify`.
- No pushear sin pedido. Main se avanza con `git push . HEAD:main` (fast-forward).
