# Pendientes para cerrar el MVP

Salieron de revisar las decisiones de producto contra el código (sesión del portfolio, 8 y 9/12/2026). La fuente original está en el repo del portfolio, en `docs/contenido-proyectos.md`, sección "Cambios anotados para el MVP". Si alguno cambia una decisión ya escrita para el portfolio, hay que actualizar también ese texto.

Etiquetas: **[API]** este repo · **[Front]** monorepo `e-commerce-nextjs` · **[Infra]** server y deploy.

## Pedidos y cobros

- [x] **[API] Stock:** descontar cuando el vendedor acepta el pedido, no al entregar.
- [x] **[API] Pedidos sin confirmar:** se hizo que vencieran solos y se quitó en la 2.0.0. Quedan en *pendiente* hasta que alguien los mueva o los cancele.
- [ ] **[API] Flujo de estados:** revisar si algún paso debería avanzar solo. Hoy todos los avanza una persona (NEW → PROCESSING → READY → COMPLETED, más CANCELLED).
- [ ] **[API] [Infra] Cobro online:** activar Mercado Pago como opción por comercio. El interruptor ya está publicado; falta conectar una cuenta real y pagar un pedido de punta a punta.
- [x] **[API] Precio al editar cantidades:** vale el de la compra, y la promo por cantidad se recalcula (si baja del mínimo, se pierde).
- [x] **[Front] Ubicación de entrega:** la selección en el mapa dentro del checkout.

## Modo demo para el portfolio

Lo que ya está en la API: `isDemo` en el tenant, el bloqueo de solo lectura con `DEMO_READ_ONLY`, `pnpm seed:demo`, el reset nocturno y `tests/demo-mode.test.js`. La guía del panel está en `front-md-guia/FRONTEND_DEMO.md`.

- [x] **[API] Entrar como invitado:** `POST /auth/demo`, que inicia sesión como el admin del comercio demo sin publicar la contraseña. Solo funciona con el tenant `isDemo`.
- [x] **[API] Límites diarios en la demo:** por ejemplo, 3 productos nuevos por día, contados por IP y con un tope global. Al pasarse, responde con un error claro para el usuario.
- [x] **[API] Spam (#54 de la revisión semanal del 7/12):** que el reset **borre** lo que crearon los visitantes en vez de desactivarlo. Además, recortar o bloquear la edición de textos libres (nombres y descripciones) en lo que ya existe, porque se ve en la tienda pública hasta el reset.
- [x] **[Front] Panel:** botón "Entrar como invitado" en el login, aviso fijo de demo y botones deshabilitados con el motivo.
- [x] **[Front] Tarea 12:** el checkout muestra solo los métodos de pago que el comercio acepta.

## Calidad y deploy

- [ ] **[Front] Rendimiento:** medir la tienda con Lighthouse mobile.
- [x] **[Infra] Deploy:** la API sale por Cloudflare Tunnel (`api.omise.com.ar`) y los fronts corren en Vercel. Al 30/12/2026: API 2.0.1 y los dos fronts al día.
- [ ] **Compra completa en producción:** desde la tienda hasta *Entregada* en el panel, con la guía `docs/CHECKLIST-CICLO-ORDEN.md`.
- [ ] **[Infra] Cloudinary:** conectar una cuenta real y subir una foto desde el panel.

## Después del MVP

- [ ] Probarlo con un primer comercio real.
- [ ] Retomar caja y despacho (hoy en `modules/_frozen`).
- [x] **[API] Deshacer una entrega** ya no devuelve el stock: solo lo devuelve cancelar el pedido.
