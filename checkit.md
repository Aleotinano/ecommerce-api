# checkit — backend

Lo propio de este repo. El flujo común está en la skill `checkit`
(`D:\mocks\vault\producto\flujo\checkit\SKILL.md`). La herramienta es
`scripts/checkit.js`.

## Ponerse al día

1. `node scripts/checkit.js resumen`: commits desde el último tag, con sus
   módulos, tareas y cambios de API. Los anteriores al formato salen como
   "(deducido)", con módulos sacados de los archivos.
2. `CHANGELOG.md`, sección **Sin publicar**.
3. `docs/AUDIT.md` §g: la próxima tarea sin ✅.

Antes de proponer algo nuevo, el grep incluye `modules/_frozen` y `modules/_beta`.

## Commitear

- **Chequeos**: `pnpm lint` y `pnpm test`. Si cambió
  `tests/__snapshots__/routes-snapshot`, cambió la API.
- **Alcance**: el módulo principal (`orders`, `catalog/products`).
- **`build`** es Dockerfile, compose y dependencias; **`ci`** es `.github/workflows`.
- Nunca se agregan los `docs/Revision-semanal-*.md`.

Trailers:

```
Modules: orders, catalog/products, tests
Task: AUDIT #15
API: sin cambios
```

- **`Modules`**: siempre. `node scripts/checkit.js modulos` da la línea de lo que
  está en stage. Se puede recortar a mano si incluye ruido (por ejemplo `raíz` por
  un `package.json` irrelevante).
- **`Task`**: solo si hay tarea: `AUDIT #N`, o el número de la revisión semanal.
- **`API`**: siempre. Lleva `sin cambios`, o qué cambia para el front en una frase
  (ruta, campo o código de error). Es lo que el repo del front necesita saber.
- **`!`**: si rompe al front, además de explicarlo en `API:`. El hook rechaza `!`
  con `API: sin cambios`.
- **El hook valida.** `.githooks/commit-msg` corre `node scripts/checkit.js check` y
  lista qué falta. Si un mensaje mal formado pasa, verificar que esté activo con
  `git config core.hooksPath` (tiene que decir `.githooks`). Los `Merge`, `Revert`
  y `fixup!` pasan sin validar.
- Si el cambio va en la próxima versión, sumar una línea en `CHANGELOG.md` §Sin
  publicar en el mismo commit.
- Main se avanza con `git push . HEAD:main`, solo con pedido.

## Sacar una versión (antes de deployar)

1. Elegir número: **MAJOR** si algún commit tiene `API:` distinto de `sin cambios`
   que rompe al front, **MINOR** si agrega algo que el front puede usar, **PATCH**
   si no.
2. `node scripts/checkit.js changelog <X.Y.Z>`: borrador agrupado por tipo, con
   los cambios de API primero.
3. Fusionarlo con §Sin publicar en `CHANGELOG.md`, renombrar la sección a
   `[X.Y.Z] — fecha` y dejar una §Sin publicar vacía arriba.
4. Actualizar `"version"` en `package.json`.
5. Commit `chore: versión X.Y.Z` y tag anotado `git tag -a vX.Y.Z -m "vX.Y.Z"`.
6. Pushear el tag solo con pedido (`git push origin vX.Y.Z`). Después sigue la skill
   `deploy`.

No se versiona sin deploy: el tag marca lo que está corriendo en producción.
