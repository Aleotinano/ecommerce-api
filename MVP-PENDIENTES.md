# Pendientes para cerrar el MVP

Salieron de revisar las decisiones de producto contra el código (sesión del portfolio, 8 y 9/12/2026). La fuente original está en el repo del portfolio, en `docs/contenido-proyectos.md`, sección "Cambios anotados para el MVP". Si alguno cambia una decisión ya escrita para el portfolio, hay que actualizar también ese texto.

Etiquetas: **[API]** este repo · **[Front]** monorepo `e-commerce-nextjs` · **[Infra]** server y deploy.

## Pedidos y cobros

- [x] **[API] Stock:** descontar cuando el vendedor acepta el pedido, no al entregar.
- [x] **[API] Pedidos sin confirmar:** que venzan solos, en vez de quedar en *pendiente* hasta que alguien los cancela a mano.
- [ ] **[API] Flujo de estados:** revisar si algún paso debería avanzar solo. Hoy todos los avanza una persona (NEW → PROCESSING → READY → COMPLETED, más CANCELLED).
- [ ] **[API] [Infra] Cobro online:** activar Mercado Pago como opción por comercio. Está implementado, pero faltan las credenciales en producción.
- [x] **[API] Precio al editar cantidades:** vale el de la compra, y la promo por cantidad se recalcula (si baja del mínimo, se pierde).
- [ ] **[Front] Ubicación de entrega:** terminar la selección en el mapa dentro del checkout.

## Modo demo para el portfolio

Lo que ya está en la API: `isDemo` en el tenant, el bloqueo de solo lectura con `DEMO_READ_ONLY`, `pnpm seed:demo`, el reset nocturno y `tests/demo-mode.test.js`. La guía del panel está en `front-md-guia/FRONTEND_DEMO.md`.

- [x] **[API] Entrar como invitado:** `POST /auth/demo`, que inicia sesión como el admin del comercio demo sin publicar la contraseña. Solo funciona con el tenant `isDemo`.
- [x] **[API] Límites diarios en la demo:** por ejemplo, 3 productos nuevos por día, contados por IP y con un tope global. Al pasarse, responde con un error claro para el usuario.
- [x] **[API] Spam (#54 de la revisión semanal del 7/12):** que el reset **borre** lo que crearon los visitantes en vez de desactivarlo. Además, recortar o bloquear la edición de textos libres (nombres y descripciones) en lo que ya existe, porque se ve en la tienda pública hasta el reset.
- [ ] **[Front] Panel:** botón "Entrar como invitado" en el login, aviso fijo de demo y botones deshabilitados con el motivo.
- [ ] **[Front] Tarea 12, antes de publicar el link:** hoy el checkout muestra todos los métodos de pago aunque el backend los rechace.

## Calidad y deploy

- [ ] **[Front] Rendimiento:** medir la tienda con Lighthouse mobile.
- [ ] **[Infra] Deploy:** definir por dónde sale la API (Cloudflare Tunnel o Tailscale Funnel) y dónde corren los fronts. El 8/12/2026 la API no respondía por ninguno de los dos.

## Después del MVP

- [ ] Probarlo con un primer comercio real.
- [ ] Retomar caja y despacho (hoy en `modules/_frozen`).
- [ ] **[API] Deshacer una entrega** devuelve el stock aunque la orden siga preparada. Se corrige solo al volver a entregarla, pero mientras tanto el catálogo muestra de más.
