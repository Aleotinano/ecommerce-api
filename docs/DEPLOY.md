# Deploy en producción

Deploy sobre **una sola máquina** que corre el stack entero con
`docker-compose.prod.yml`: Postgres + Redis + backend. Es el mismo compose de
siempre, no una arquitectura distinta — lo que cambia respecto de dev está en
[§Qué cambia entre dev y prod](#qué-cambia-entre-dev-y-prod).

La máquina de referencia es un **mini PC casero** (Intel Celeron J1900, 4 GB de
RAM, disco mecánico) con Ubuntu Server 24.04 sin GUI, y se expone a internet con
**Tailscale Funnel** o, con dominio propio, con un **Cloudflare Tunnel**
([§4.5](#45-dominio-propio-cloudflare-tunnel)). Los pasos son los mismos en
cualquier Linux con Docker.

> [!important] Por qué Funnel y no un reverse proxy propio
> La conexión es hogareña y probablemente esté detrás de **CGNAT**: no hay IP
> pública que apuntar ni puertos que abrir en el router, así que un Caddy o un
> nginx propio no tendrían por dónde recibir tráfico. Funnel resuelve las tres
> cosas de una: sale por conexión saliente (el CGNAT deja de importar), termina
> el TLS y emite el certificado solo.
>
> Lo que se paga: **un nodo de Tailscale es un solo hostname**. No hay
> subdominio por tienda, así que el multi-tenant va enteramente por el header
> `X-Tenant-Slug` — ver [§Multi-tenant sin subdominios](#6-multi-tenant-sin-subdominios),
> que es el punto que hay que tener claro antes de empezar.

---

## Requisitos previos

| Qué | Detalle |
|---|---|
| Una cuenta de Tailscale | El tier gratis alcanza. Funnel hay que **habilitarlo explícitamente** en la tailnet, ver paso 2 |
| Docker Engine + `docker compose` | En la máquina, no en un contenedor |
| El repo con `pnpm-lock.yaml` commiteado | Ver [§El lockfile](#el-lockfile-tiene-que-estar-en-git) |

**No hace falta**: dominio propio, registro DNS, certificado, puertos abiertos en
el router, ni IP pública.

### Sobre la máquina

4 GB de RAM compartidos entre Postgres, Redis, Node y el sistema. Hoy ningún
servicio tiene límite de memoria declarado en el compose: si el stack empieza a
apretar, ese es el primer lugar a mirar (`mem_limit` por servicio y
`NODE_OPTIONS=--max-old-space-size` en el backend).

El disco es mecánico, así que **el build es la parte lenta**, no el runtime. La
rotación de logs ya está puesta en el compose (`10m` × 3 por servicio); sin eso el
driver `json-file` crece sin techo.

`argon2` es la única dependencia nativa del proyecto y trae prebuild para
`linux-x64` **musl** (`node_modules/argon2/prebuilds/linux-x64/argon2.musl.node`),
que es exactamente la combinación de `node:24-alpine` en esta máquina. No compila
nada.

Con cortes de luz ocasionales, los servicios llevan `restart: always`: dejá el
demonio de Docker habilitado al boot (`sudo systemctl enable docker`) y el stack
vuelve solo.

## 1. Instalar Docker

```bash
sudo apt update && sudo apt install -y ca-certificates curl git
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER" && newgrp docker
```

## 2. Tailscale y Funnel

```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up
```

Funnel no viene habilitado por defecto: hay que darle a este nodo el atributo
`funnel` en la ACL de la tailnet, desde la consola de administración de
Tailscale. Si falta, el comando del paso 4 falla con un mensaje que dice
exactamente eso y linkea a dónde habilitarlo.

Anotá el hostname que te queda, que es la URL pública de la API:

```bash
tailscale status --json
```

El `DNSName` sale con la forma `<tu-host>.<tailnet>.ts.net`. **Ese valor va a
`BASE_URL`** en el paso siguiente, y tiene que coincidir carácter por carácter.

> [!warning] El nombre no existe para el resto de internet hasta que Funnel esté arriba
> `<tu-host>.<tailnet>.ts.net` se publica en el DNS **público** recién cuando Funnel
> queda activo (paso 4.4), y la propagación no es instantánea. Hasta entonces el
> nombre resuelve **sólo dentro de la tailnet**, por MagicDNS.
>
> El síntoma desde afuera es un **error de DNS del browser** — "no se encontró la
> dirección del servidor" — o un mensaje de Tailscale sobre configuración y permisos
> de DNS, y se confunde muy fácil con un problema de permisos de la tailnet o con un
> rechazo del backend. No es ninguna de las dos: mientras falle el DNS **no hay
> conexión TCP**, así que es imposible ver un 403 de CORS ni ningún otro código de la
> app. Desde el server se ve todo bien, porque ahí resuelve por MagicDNS — por eso el
> error se siente como "anda acá pero no allá".
>
> Cómo distinguirlo, desde una máquina **fuera** de la tailnet:
>
> ```bash
> dig +short <tu-host>.<tailnet>.ts.net @1.1.1.1
> ```
>
> Tiene que devolver IPs **públicas** de los ingress de Tailscale (`199.38.181.x`,
> `209.177.145.x` y similares). Si no devuelve nada, todavía no se publicó: esperá y
> repetí. Si devuelve una `100.x`, estás resolviendo por MagicDNS y esa máquina no
> está afuera de la tailnet, así que la prueba no vale.

## 3. Clonar y configurar

```bash
git clone <tu-repo> omise-api && cd omise-api
cp .env.example .env
openssl rand -hex 24
openssl rand -hex 32
```

Editá `.env`. Lo mínimo que **tiene** que cambiar respecto del ejemplo:

> [!note] La URL pública ya la sabés, no hace falta esperar al Funnel
> El hostname se asigna cuando el nodo entra a la tailnet (`tailscale up`, paso 2).
> `tailscale funnel` sólo lo expone: no lo cambia. Así que el `.env` se completa
> entero de una, sin volver después.

```ini
NODE_ENV=production
BASE_URL=https://<tu-host>.<tailnet>.ts.net
APP_URL=https://panel.midominio.com
STORE_APP_URL=https://tienda.midominio.com
ORIGINS=https://panel.midominio.com,https://tienda.midominio.com

SECRET_JWT_KEY=<algo largo y random>

POSTGRES_PASSWORD=<un hex de 24>
REDIS_PASSWORD=<otro hex de 24>
SECRET_ENC_KEY=<un hex de 32>
```

> [!warning] Las passwords, en hex
> `REDIS_PASSWORD` viaja dentro de `REDIS_URL`. Una password con `@` o `/` rompe
> el parseo de la URL y el backend arranca sin cache, en silencio. `openssl rand
> -hex` no genera esos caracteres; un gestor de passwords sí.
>
> Y un `$` es peor, porque falla más lejos: compose **interpola** `$VAR` dentro de
> `.env`, así que una password con `$` llega mutilada al contenedor y el síntoma
> es "la password es incorrecta" con la password bien escrita en el archivo. Si
> necesitás un `$` literal, se escribe `$$`. El `.env` de desarrollo de este repo
> ya tiene un valor así: `docker compose config` lo avisa con un
> `variable is not set. Defaulting to a blank string`.

`DATABASE_URL`, `REDIS_URL`, `PORT`, `NODE_ENV` y `TRUST_PROXY` **los pisa el
compose**: lo que pongas en `.env` para esas cinco no se usa en producción.

> [!important] `APP_URL` y `STORE_APP_URL` son los frontends, no la API
> Con ellas se arman los links que abre una persona: `APP_URL/verify-email` y
> `STORE_APP_URL/me/verify-email` en los emails de verificación, y
> `APP_URL/dashboard/config` a la vuelta del OAuth de Mercado Pago, y
> `STORE_APP_URL/pedido/<token>` a la vuelta de pagar un pedido. Van sin ruta. Si
> faltan, el arranque **no** falla: `APP_URL` cae a `BASE_URL` (esas páginas no existen
> en la API, dan 404) y `STORE_APP_URL` a `http://localhost:3000`.
>
> Con una tienda por subdominio, `STORE_APP_URL=https://{slug}.midominio.com`, con
> `{slug}` escrito tal cual. Ver «Una entrada por tienda» más abajo.

> [!important] `BASE_URL` tiene que ser **exactamente** el host por el que entran
> las requests
> No es cosmético ni sólo para armar links: de ahí sale el host que el resolutor
> de tenant descarta como "esto es la API, no una tienda". El hostname de Funnel
> tiene cuatro labels, así que si `BASE_URL` no coincide, `<tu-host>` se lee como
> slug de tenant y **todo `/store/*` contesta `TENANT_NOT_FOUND`** — el catálogo,
> el carrito, el checkout y el chat — mientras el panel admin sigue funcionando
> normal. Es el síntoma más confuso que tiene este backend.
>
> Sin barra final. Ver `docs/ARCHITECTURE.md` §Multi-tenancy.

> [!warning] `ORIGINS` es obligatoria acá y el arranque falla sin ella
> Es el CSV con **todos** los orígenes de browser. Vacía no degrada nada: rechaza
> *todas* las requests por CORS. Antes la app arrancaba igual y el síntoma era un
> panel entero muerto sin ninguna pista, así que ahora el contenedor directamente
> no levanta y el mensaje dice qué falta.
>
> El **storefront también va acá**, con el dominio de **cada** tienda. Que
> `modules/storefront/store.routes.js` monte `storeCors()` —que acepta cualquier origen— no lo
> exime: el CORS global de `app.js` corre **antes**, y no se limita a no emitir
> headers, contesta **403 `CORS_ORIGIN_NOT_ALLOWED`**. O sea que la request muere
> antes de entrar al router de `/store`, y `storeCors()` sólo termina agregando
> `Authorization` a los headers expuestos. Olvidarse un dominio da el mismo perfil
> de falla que `BASE_URL` mal: **panel funcionando, tienda muerta**.
>
> La barra final se descarta sola (`https://panel.com/` = `https://panel.com`),
> que era el error de configuración más fácil de cometer y más difícil de ver.

> [!caution] `ORIGINS` es también la defensa de CSRF — no es una lista de lectura
> La cookie de sesión del panel es `SameSite=None` en producción, y no puede ser
> otra cosa: el panel vive en un dominio y la API en otro, así que con `Strict` el
> browser no la manda nunca y el login no funciona (anda en dev porque ahí todo es
> localhost). Con `None`, lo que impide que un sitio cualquiera opere el panel con
> la sesión del admin es **esta lista**: un origen no listado se come 403 en el
> preflight, y la API sólo parsea JSON, así que un POST de formulario —el único
> que no preflightea— no llega con un body legible.
>
> Corolario operativo: **agregar un dominio acá es darle permiso de escritura
> sobre el panel.** No metas orígenes "por las dudas", y pensalo dos veces antes de
> agregar dominios de preview deployments, que son efímeros y públicos.

### Una entrada por tienda, o un patrón de subdominio

Con las tiendas en `{tenant}.midominio.com`, enumerar una por una significa editar
el `.env` y **reiniciar el backend** cada vez que entra un cliente. Eso lo resuelve
`STORE_APP_URL` con `{slug}`:

```ini
STORE_APP_URL=https://{slug}.midominio.com
ORIGINS=https://panel.midominio.com
```

De ahí salen los links de cada comercio y también el permiso de CORS de sus
subdominios, que alcanza **solo a `/store` y `/order-statuses`**. Un script metido en
una tienda no puede operar el panel con la sesión del admin.

> [!caution] No pongas el comodín en `ORIGINS`
> `ORIGINS=…,https://*.midominio.com` también funciona, pero le da a **cada** tienda
> permiso de escritura sobre el panel. Queda para orígenes que de verdad son del panel.

El patrón, en cualquiera de las dos variables, vale por **un** label y respeta esquema y puerto. Lo único que se afloja
es el subdominio:

| origen | `https://*.midominio.com` |
|---|---|
| `https://mesa-dulce.midominio.com` | ✅ |
| `https://midominio.com` (el apex) | ❌ — listalo aparte si lo necesitás |
| `https://a.b.midominio.com` | ❌ |
| `http://mesa-dulce.midominio.com` | ❌ — el esquema es parte del patrón |
| `https://mesa-dulce.midominio.com:8443` | ❌ — el puerto también |
| `https://malamidominio.com` | ❌ |
| `https://midominio.com.atacante.test` | ❌ |

Que corte en un nivel no es una limitación arbitraria: **Universal SSL gratis de
Cloudflare cubre el apex y un nivel de subdominio**, así que `a.b.midominio.com`
no llega con TLS válido de todos modos.

> [!caution] El patrón tiene que colgar de un dominio propio
> `https://*.com.ar` o `https://*.co.uk` no son un descuido cosmético: le dan
> permiso de escritura sobre el panel a cualquiera que registre un dominio bajo
> ese sufijo. **El arranque falla** con esas entradas, y con cualquier patrón mal
> escrito (`*` en el medio, sin punto, sin esquema) — descartarlas en silencio
> deja el mismo síntoma que no haberlas puesto, con el agravante de que el que las
> escribió se cree cubierto. La validación corre en todo entorno, no sólo en
> producción; ver `shared/utils/origin.js`.
>
> `https://*.midominio.com` sí es válido: dos labels donde el primero es un
> dominio registrable.

El patrón **no** exime de verificar con un preflight (más abajo, paso 4): que la
lista tenga la forma correcta no prueba que el backend la haya leído.

> [!caution] Detrás del rewrite de Vercel el síntoma es peor: catálogo que carga y
> carrito que no
> Con `browser → Vercel → Funnel → app` el browser habla *same-origin* contra
> Vercel, así que un **GET no lleva header `Origin`** y cae en la rama sin origen
> de `shared/middleware/cors.js`: pasa igual, con `ORIGINS` mal configurada. Pero los
> **POST/PUT/DELETE sí mandan `Origin`** aun same-origin, y Vercel lo reenvía
> upstream. Si ese dominio no está en `ORIGINS`, el catálogo se ve perfecto y el
> carrito tira 403 — parece un bug de la tienda y no lo es.
>
> Verificalo con un POST real (no un GET) desde el dominio de Vercel antes de dar
> el deploy por bueno. Ver el paso 4.

## 4. Levantar y exponer

De a una pieza y verificando cada una, en vez de un `up -d` de todo junto. En un
J1900 con disco mecánico el arranque simultáneo de Postgres, Redis y el backend
tarda lo suficiente como para que un fallo parezca lentitud.

Primero, construir la imagen. Tarda varios minutos en este hardware:

```bash
docker compose -f docker-compose.prod.yml build
```

### 4.1 Postgres y Redis, solos

```bash
docker compose -f docker-compose.prod.yml up -d postgres redis
```

**Esperar** hasta que Postgres figure `healthy` — el backend depende de eso para
arrancar:

```bash
docker compose -f docker-compose.prod.yml ps
```

Verificá **cada uno por separado**, no alcanza con que el contenedor esté `Up`:

```bash
docker compose -f docker-compose.prod.yml exec postgres pg_isready -U omise -d omise
```

> Esperado: `accepting connections`. Si dice `no response`, todavía está
> inicializando el datadir — es la primera vez, dale un minuto. Si el contenedor
> se reinicia en loop, mirá `logs postgres`: casi siempre es un `POSTGRES_PASSWORD`
> con un `$` sin escapar (se escribe `$$`, ver arriba).

Redis, y acá van **dos** comandos, porque el que importa es el que tiene que
fallar:

```bash
docker compose -f docker-compose.prod.yml exec redis redis-cli ping
```

> Esperado: **`NOAUTH Authentication required.`** Si contesta `PONG`, el
> `--requirepass` no está activo y el Redis está sin password. Frená acá.

```bash
docker compose -f docker-compose.prod.yml exec \
  -e REDISCLI_AUTH="$(grep -m1 '^REDIS_PASSWORD=' .env | cut -d= -f2-)" \
  redis redis-cli ping
```

> Esperado: `PONG`. Si da `WRONGPASS`, el valor del `.env` no es el que levantó el
> contenedor: recreá con `up -d --force-recreate redis`.

### 4.2 Migraciones

```bash
docker compose -f docker-compose.prod.yml run --build --rm migrate
```

> `--build` es obligatorio: `migrate` está bajo el perfil `tools` y `docker compose build`
> no reconstruye los servicios con perfil. Sin él corre la imagen vieja, que no trae las
> migraciones nuevas, y contesta `No pending migrations to apply` aunque falten: el backend
> nuevo arranca `healthy` y la tienda da 500 `P2022` (pasó el 2026-12-10).

> Esperado, en un deploy nuevo: la lista de migraciones aplicadas y
> `All migrations have been successfully applied`. En uno que ya corrió:
> `No pending migrations to apply`.
>
> Si dice `Can't reach database server`, Postgres no terminó de arrancar —
> esperá a que `ps` lo muestre `healthy` y repetí. El contenedor es one-shot y no
> deja nada a medias: se puede reintentar sin miedo.

### 4.3 El backend

```bash
docker compose -f docker-compose.prod.yml up -d backend
```

Publica en `127.0.0.1:3001` — sólo loopback, así que hasta acá no lo alcanza nadie
de la red de casa. Si el 3001 ya está ocupado en el host (en mica lo usa editflow),
poné `HOST_PORT=3002` en `.env` y usá ese puerto en el `curl` y en el Funnel.
Comprobalo **antes** de exponerlo:

```bash
curl http://127.0.0.1:3001/health
```

> Esperado: `{"status":"ok"}`. Si no contesta, `logs backend`. El modo de falla más
> común es el arranque abortado por una env faltante: el mensaje de zod dice cuál,
> y el contenedor no queda a medias — se niega a levantar entero.

Y confirmá que Redis conectó **desde la app**, que es distinto de que el
contenedor esté arriba:

```bash
docker compose -f docker-compose.prod.yml logs backend | grep -i redis
```

> Esperado: `redis connected` y `redis ready`. Si ves
> `redis initial connection failed, will retry`, la password de `REDIS_URL` no
> coincide con la del contenedor. **Esto no rompe nada visible**: la app degrada a
> memoria y sigue andando, más lenta y sin cache compartido, para siempre. Es el
> fallo más fácil de no ver de todo el deploy.

### 4.4 Recién ahora, el Funnel

```bash
sudo tailscale funnel --bg 3001
```

```bash
docker compose -f docker-compose.prod.yml ps
```

El backend tiene que figurar en `healthy`. Si queda en `unhealthy`, mirá los
logs: `docker compose -f docker-compose.prod.yml logs backend`.

Y la verificación de punta a punta, **desde fuera de la tailnet**:

```bash
curl https://<tu-host>.<tailnet>.ts.net/health
```

> Esperado: `{"status":"ok"}`. Un **502** con el contenedor `healthy` significa que
> Funnel no encuentra nada escuchando en 3001: revisá que el `ports:` del backend
> siga publicando en loopback.

Y la verificación de CORS, que `/health` **no** cubre: `curl` sin `Origin` cae en
la rama "no es un browser" y pasa siempre, así que hay que mandar el header a
mano, con el dominio exacto que va a usar el browser:

```bash
curl -i -X OPTIONS https://<tu-host>.<tailnet>.ts.net/store/cart \
  -H "Origin: https://tienda.midominio.com" \
  -H "Access-Control-Request-Method: POST"
```

**204** con un header `access-control-allow-origin` que repita ese dominio = está
en la lista. **403 `CORS_ORIGIN_NOT_ALLOWED`** = falta en `ORIGINS`. No toca
datos: el preflight lo contesta el middleware global, antes de cualquier router.
Repetilo por cada storefront y por el panel.

> [!note] Por qué el backend publica puerto y Postgres/Redis no
> Funnel corre en el **host** y no ve la red interna de compose, así que el
> backend tiene que publicar en el host para que lo alcance. El bind explícito a
> `127.0.0.1` es la mitad importante: lo llega `tailscaled` y nadie más. Un
> `"3001:3001"` pelado lo abriría a toda la LAN.
>
> Postgres y Redis siguen sin `ports:` — se hablan por la red de compose. Un
> Redis alcanzable es RCE directa (`CONFIG SET dir` + `authorized_keys`).

### 4.5 Dominio propio: Cloudflare Tunnel

Funnel no admite dominios propios: solo sirve `*.ts.net`. Para que la API viva en
`api.<tu-dominio>` (lo que pide, por ejemplo, la URL de redirección del OAuth de
Mercado Pago, que conviene que no cambie), el dominio va con DNS en Cloudflare y un
**túnel `cloudflared`** en el host. Igual que Funnel, sale por conexión saliente: el
CGNAT no importa y el TLS lo pone Cloudflare.

El túnel se **gestiona localmente** (`/etc/cloudflared/config.yml`, servicio systemd
`cloudflared`): las rutas no se editan desde el panel de Cloudflare.

```yaml
tunnel: <id-del-túnel>
credentials-file: /etc/cloudflared/<id-del-túnel>.json

ingress:
  - hostname: api.<tu-dominio>
    service: http://localhost:<HOST_PORT>
  - service: http_status:404
```

Validar antes de reiniciar, y reiniciar recién si dice `OK`:

```bash
sudo cloudflared tunnel --config /etc/cloudflared/config.yml ingress validate
sudo systemctl restart cloudflared
```

> [!warning] Lo que corre es lo que se cargó al arrancar
> `cloudflared` lee el archivo solo al iniciar. Si el archivo se pisa después (un
> respaldo restaurado de más), el túnel sigue sirviendo lo viejo en memoria y el
> próximo reinicio de la máquina carga otra cosa. Lo que está cargado se ve en
> `curl -s http://127.0.0.1:20241/config`: tiene que coincidir con el archivo.

Después, en `.env`, `BASE_URL=https://api.<tu-dominio>` (de ahí salen el callback del
OAuth y el webhook de Mercado Pago) y `docker compose ... up -d
--force-recreate backend`.

`TRUST_PROXY` se queda en `1`: medido el 2026-12-10, con el túnel `req.ip` es la IP
real del visitante, igual que con Funnel. Funnel y el túnel pueden convivir apuntando
al mismo puerto mientras haya fronts que todavía usan el hostname `ts.net`.

## 5. Verificar `TRUST_PROXY` — una vez, mirando

El compose deja `TRUST_PROXY: "1"` asumiendo un salto (`tailscaled` agregando
`X-Forwarded-For`). **Confirmalo la primera vez**, porque si el número está mal,
`req.ip` es la IP equivocada y los cinco rate limiters de
`shared/middleware/rateLimit.js` meten a todos los visitantes en el mismo balde — 200
req / 15 min compartidos entre toda la tienda.

Pegale al hostname público **desde fuera de la tailnet** (datos del celular, por
ejemplo) y buscá la línea que la app loguea **una sola vez**, en el primer request:

```bash
docker compose -f docker-compose.prod.yml logs backend | grep "cadena de proxies"
```

Sale algo así, y se lee entero:

```json
{"xForwardedFor":"203.0.113.7","hops":1,"reqIp":"203.0.113.7",
 "socketRemoteAddress":"127.0.0.1","trustProxy":1,...}
```

| Qué ves | Qué significa |
|---|---|
| `hops` = `trustProxy` y `reqIp` = la IP real | Está bien |
| `xForwardedFor` es `null` | **Funnel no propaga el header.** La IP real no llega nunca y ningún `TRUST_PROXY` lo arregla: hay que replantear el rate limiting |
| `hops` > `trustProxy` | Alguien sumó un salto (un rewrite de Vercel, típicamente). Subí el número |
| `reqIp` = `socketRemoteAddress` habiendo `xForwardedFor` | Express no está confiando en el header: `TRUST_PROXY` quedó corto |
| `reqIp` en `100.64.0.0/10` con `hops` = `trustProxy` | El request entró **desde tu propia tailnet**, y esa ES la IP real de ese cliente. No tocar nada |

Es una línea por proceso, así que si ya la pasaste, reiniciá el backend para
volver a verla.

Si la IP del request es la tuya real, `1` está bien.

> [!warning] Una IP del rango `100.64.0.0/10` NO es motivo para subir el número
> Ese rango es el CGNAT de Tailscale, y en este log aparece cuando el request entró
> **desde otro nodo de tu tailnet**: esa es la IP real de ese cliente y la cadena está
> bien. Subir `TRUST_PROXY` por verla es peor que no hacer nada — con el número más
> alto que los saltos reales, Express toma una entrada de `X-Forwarded-For` que
> escribe el cliente, y cualquiera puede falsear su IP para saltearse los rate
> limiters. Lo que decide es `hops`, no de qué rango sea la IP.

> [!important] `1` vale mientras el front le pegue **directo** al Funnel
> Hoy no hay rewrite de Vercel: el browser llama al hostname del Funnel, así que
> hay un solo salto. Si algún día se agrega un rewrite, Vercel proxea server-side y
> pasan a ser **dos** — con `1`, Express devuelve la IP del servidor de Vercel como
> si fuera la del visitante y los limiters cuentan a todo el planeta como un
> cliente. Verificalo de nuevo **con la cadena completa armada**: medirlo antes de
> que exista el proxy da un falso positivo, porque con un salto `1` parece
> correcto igual.
>
> | Topología | `TRUST_PROXY` |
> |---|---|
> | Local, sin nada adelante | `0` |
> | `browser → Funnel → app` (hoy) | `1` |
> | `browser → Vercel (rewrite) → Funnel → app` | `2` |
>
> **Confirmado el 2026-08-18 contra el deploy de `micahost`**: Funnel *agrega* su
> entrada, no la pisa. Llega una sola, con la IP real del cliente, y `reqIp` la
> refleja. O sea que `1` es correcto para la topología de hoy y el rate limiting por
> IP discrimina de verdad. Lo que sigue **sin medir** es la fila de dos saltos: eso
> hay que verificarlo con el rewrite ya armado, no antes.

> [!note] Tres rutas tienen dos techos, según quién llame
> `/store/config`, `/store/page` y `/order-statuses` las pide el **servidor** de
> Vercel en cada render (SSR), no el browser: llegan todas con la IP de egreso de
> Vercel. En el balde por IP del limiter general eso son ~13 renders por minuto
> para la tienda entera antes del 429, así que se saltean el general.
>
> No pueden compartir un solo techo, porque son dos poblaciones distintas: la IP de
> Vercel agrega a **todos** los visitantes de una tienda, y una IP cualquiera es
> **una persona**. Se separan por el header `Origin` —el fetch server-to-server de
> Next no lo manda, un browser cross-origin siempre sí— y cada request pasa por
> exactamente uno:
>
> | Población | Limiter | Clave | Techo / 15 min |
> |---|---|---|---|
> | SSR (sin `Origin`) | `ssrReadLimiter` | `<tenant>:<ip>` | 3000 |
> | Browser (con `Origin`) | `browserReadLimiter` | `<ip>` | 120 |
>
> Si agregás una ruta nueva que consuma el SSR, sumala a `SSR_PATHS` en
> `shared/middleware/rateLimit.js` **y montale los dos limiters**, o vas a ver 429 sin
> explicación.
>
> Con `SSR_SHARED_SECRET` seteada en los dos lados, la separación deja de inferirse:
> sólo entra al balde de máquina quien mande ese secreto en `X-SSR-Key`. Vale la
> pena setearla por algo más que el curl — **si algún día se agrega un rewrite de
> Vercel, la heurística de `Origin` se da vuelta en silencio**: un GET same-origin
> del browser tampoco manda `Origin`, así que todo el tráfico de visitantes caería
> en el balde de máquina y el techo humano no se activaría nunca. El secreto no
> depende de eso.
>
> Del lado de Next la variable **no** puede llamarse `NEXT_PUBLIC_*`: esas se
> inlinean en el bundle del browser y el secreto viajaría a cada visitante.

## 6. Multi-tenant sin subdominios

Un nodo de Tailscale = un hostname, así que el diseño de subdominio-por-tenant
(`acme.midominio.com` → tenant `acme`) **no aplica en este deploy**. Todas las
tiendas se distinguen por el header:

```
X-Tenant-Slug: <slug>
```

El código ya lo soporta sin cambios: `modules/tenants/tenant.middleware.js` resuelve por host y,
si el host es el de la API, cae al header. Lo que **no** es opcional es que el
frontend lo mande siempre — el storefront lo trata como invariante y falla antes
de hacer la request si no puede resolver el slug.

La única ruta que no necesita tenant es `/order-statuses`, y es a propósito: es
una tabla estática del sistema, sin datos de nadie.

### Probar con el frontend en localhost

Mientras los fronts no estén deployados se los puede correr en local contra esta API,
pero hay una trampa: con `NODE_ENV=production` la rama de `shared/middleware/cors.js` que
acepta cualquier `*.localhost` **está apagada** (la condición es `!isProd &&
isLocalhostOrigin(origin)`). Contra este server un origen de localhost pasa sólo si
está listado **explícitamente**:

```ini
ORIGINS=https://panel.midominio.com,http://localhost:3000
```

Y si el storefront local entra por subdominio de tenant, `http://<slug>.localhost:3000`
es **otro origen distinto** y también hay que listarlo, uno por cada tenant que quieras
probar. Se evita corriendo el front en `localhost:3000` pelado y mandando el header
`X-Tenant-Slug`, que además es como funciona este deploy.

> [!caution] Sacá los orígenes de localhost cuando entren los dominios reales
> `ORIGINS` es la defensa de CSRF del panel, no una lista de lectura: cada entrada es
> permiso de escritura. Un `http://localhost:3000` listado en producción se lo queda
> cualquier cosa que corra en la máquina de quien tenga sesión de admin.

La cookie de sesión del panel es `Secure; SameSite=None` en producción
(`modules/auth/auth.controller.js`). Desde una página `http://localhost:3000` contra
`https://<tu-host>.<tailnet>.ts.net` debería viajar — `http://localhost` cuenta como
contexto seguro — pero confirmalo en devtools, Application → Cookies: si el login
devuelve 200 y la request siguiente sale 401, la cookie no se está guardando y no hay
ningún error que lo diga.

Probalo con un tenant real antes de dar el deploy por bueno:

```bash
curl -H "X-Tenant-Slug: <slug-real>" https://<tu-host>.<tailnet>.ts.net/store/config
```

## 7. Crear el tenant y su admin

La imagen no lleva gestor de paquetes, así que los scripts se invocan con `node`
directo (no `pnpm`):

```bash
docker compose -f docker-compose.prod.yml exec backend node prisma/create-tenant.js
```

```bash
docker compose -f docker-compose.prod.yml exec backend node prisma/create-tenant.js --list
```

> [!danger] Nunca corras `prisma/seed.js` contra esta base
> Hace un **TRUNCATE completo** antes de sembrar. En el server con datos del
> cliente cargados, eso es la pérdida total.

### La tienda de demo

`prisma/demo/index.js` crea (o resetea) el tenant `demo`: una tostaduría inventada
con catálogo, un combo y 8 órdenes repartidas en todos los estados del ciclo. Solo
toca ese tenant, así que convive con los reales. La contraseña del admin
(`admin@demo.test`, o `DEMO_ADMIN_EMAIL`) sale de `DEMO_ADMIN_PASSWORD`; sin ella se
genera una y se imprime una sola vez. Conviene dejarla en el `.env` del server: el
contenedor la recibe por `env_file` y el cron de abajo no necesita pasarla.

```bash
docker compose -f docker-compose.prod.yml exec backend node prisma/demo/index.js
```

**Modo demo.** El tenant queda con `Tenant.isDemo`, y como las credenciales del admin
son públicas, el panel le rechaza con `403 DEMO_READ_ONLY`:
- escribir en Equipo y en Configuración (incluye credenciales, logo, costos de envío
  y atributos);
- subir archivos: fotos de productos y categorías, logo y comprobantes.

Pedidos, catálogo (sin fotos nuevas) y la tienda andan normal. El guard está en
`modules/auth/permission.middleware.js` y `shared/middleware/upload.js`.

**Reset.** Volver a correr el seed deja la demo como recién creada:
- catálogo y config vuelven a lo del seed, con stock repuesto;
- lo que crearon los visitantes (productos, variantes, categorías) se borra;
- se borran todas las órdenes y los carritos del tenant, y se recrean las 8 de ejemplo
  con fechas de hoy;
- con `DEMO_ADMIN_PASSWORD`, la contraseña del admin vuelve a esa.

Va en el crontab, cada noche:

```cron
30 4 * * * cd /home/<usuario>/omise-api && docker compose -f docker-compose.prod.yml exec -T backend node prisma/demo/index.js >> /home/<usuario>/demo-reset.log 2>&1
```

**Fotos.** Con el modo demo activo no se pueden subir. Para cargarlas una vez:
1. Correr el seed con `-e DEMO_UNLOCK=1`: el tenant queda sin el modo demo.
2. Configurar el Cloudinary del tenant y subir las fotos desde el panel.
3. Volver a correr el seed sin la variable. Las fotos sobreviven a los resets porque
   el seed no toca `imageUrl`.

## 8. Lo que NO entra en la V1

**Tres módulos quedan apagados en este deploy.** Están implementados —no hay nada
a medio hacer— pero ningún tenant los usa: el cobro es en efectivo o por
transferencia (flujo manual, lo confirma una persona), el canal con el comprador es
WhatsApp por fuera de la API, y las sugerencias de contenido son una herramienta
interna que no hace falta para vender.

Apagados no es un estado degradado, es el estado normal: **no pongas sus
credenciales en `.env` y listo.**

| Módulo | Cómo queda inactivo | Qué pasa si algo lo invoca |
|---|---|---|
| MercadoPago | no hay nada en `.env`: es por comercio. Sin cuenta conectada, o con el cobro online apagado en el panel, la tienda no ofrece pagar online (`mercadoPagoCheckout: false`) | elegirlo en el checkout es `409 MERCADOPAGO_ACCOUNT_NOT_CONNECTED` |
| WhatsApp | sin `WHATSAPP_APP_SECRET` / `WHATSAPP_ACCESS_TOKEN` | el webhook responde inactivo; ya estaba diseñado así |
| Sugerencias de contenido | sin la key del proveedor LLM | el endpoint falla; nada más del backoffice depende de él |

> [!important] No hay interruptor por módulo: el chat y las sugerencias comparten la key
> `services/chat/` y `services/content-suggestions/` importan **el mismo** cliente
> (`shared/llm/index.js`), que elige proveedor con `LLM_PROVIDER` (`gemini` por
> default, `anthropic` la otra opción). O sea que la key —`GEMINI_API_KEY` o
> `ANTHROPIC_API_KEY`— los prende y los apaga a los dos juntos.
>
> Consecuencia práctica para la V1: si querés el **chat de la tienda** prendido, la
> key va igual, y las sugerencias quedan disponibles aunque no las uses. No es un
> problema de seguridad —son endpoints del panel, detrás de auth— pero sí de costo:
> las dos consumen del mismo presupuesto de LLM. El cost-guard por tenant
> (`modules/_beta/chat/cost-guard.js`) y `CHAT_DAILY_LIMIT` son lo que pone el techo.

No hay nada que registrar en Meta ni en MercadoPago, y **el catálogo, las órdenes,
la caja y el storefront no dependen de ninguno de los dos**: el modelo de datos ya
tiene el camino manual completo (`paymentConfirmedById`, `MANUAL_CHANNELS =
["CASH", "TRANSFER"]`, y el módulo de caja ignorando el canal `GATEWAY`).

Para prenderlos más adelante alcanza con cargar las credenciales en `.env` y
reiniciar: el código sigue ahí, no se borró nada. Ahí sí van estas URLs:

| Proveedor | URL |
|---|---|
| MercadoPago — webhook | `<BASE_URL>/mercadopago/webhook/<tenantId>`: lo arma solo cada link de pago, no se registra en MP |
| MercadoPago — `back_url` | `<STORE_APP_URL>/pedido/<token>` |
| WhatsApp (Meta) | `https://<tu-host>.<tailnet>.ts.net/webhooks/whatsapp` (GET verify + POST) |

> [!note] El arreglo de CORS sigue haciendo falta igual
> Aunque no haya webhooks, el `HEALTHCHECK` del Dockerfile también llega sin
> header `Origin` — y con el bug viejo dejaba el contenedor `unhealthy` para
> siempre. Ver [§Qué cambia entre dev y prod](#qué-cambia-entre-dev-y-prod);
> `tests/production-mode.test.js` lo cubre.

## 9. Backups

```bash
chmod +x scripts/backup-db.sh
```

```bash
crontab -e
```

```cron
0 3 * * * /home/<usuario>/omise-api/scripts/backup-db.sh >> /home/<usuario>/backup.log 2>&1
```

Restaurar:

```bash
gzip -dc backups/omise-20260811-030000.sql.gz | docker compose -f docker-compose.prod.yml exec -T postgres psql -U omise -d omise
```

> [!danger] Los backups viven en la misma máquina que la base
> `scripts/backup-db.sh` deja los `.sql.gz` en `backups/`, en este mismo disco.
> Con una sola máquina, disco mecánico y cortes de luz, eso no es un backup: es
> una copia que se pierde junto con el original. **Copialos afuera** — otra
> máquina de la tailnet es lo más directo, porque la red ya está.

> [!important] Un backup que nunca se restauró no es un backup.
> Probá la restauración una vez, contra una base descartable, antes de confiar en
> el cron.

### Transferencias de Mercado Pago

Si algún tenant conectó su cuenta de MP (ver `docs/servicios/dominio/Movimientos.md`),
el importador va en el mismo crontab, cada 2 minutos. Los tenants sin cuenta se
saltean solos:

```cron
*/2 * * * * cd /home/<usuario>/omise-api && docker compose -f docker-compose.prod.yml exec -T backend node scripts/import-mp-movements.js >> /home/<usuario>/movements.log 2>&1
```

`node` y no `pnpm movements:import`: la imagen de runtime no trae pnpm (ver el
Dockerfile). Solo loguea cuando entra algo o algo falla, así que el log no crece con
cada corrida. Para probar a mano sin escribir nada, agregá
`--tenant=<slug> --dry-run` al final del comando.

### Vencimiento de pedidos

Los pedidos de la tienda que nadie acepta se cancelan solos pasado el
vencimiento del tenant (`TenantConfig.orderExpiryHours`, 24 h por defecto, editable
desde el panel). Las horas no corren los
días que el comercio no trabaja (`TenantConfig.workDays`). No se tocan los que ya tienen algún
cobro anotado o un comprobante cargado. Va en el mismo
crontab, cada 15 minutos:

```cron
*/15 * * * * cd /home/<usuario>/omise-api && docker compose -f docker-compose.prod.yml exec -T backend node scripts/expire-orders.js >> /home/<usuario>/expire-orders.log 2>&1
```

Solo loguea cuando vence algo. Para ver qué vencería sin tocar nada, agregá
`--dry-run` al final.

### Renovación de Mercado Pago (OAuth)

Las cuentas conectadas con el botón "Conectar Mercado Pago" tienen un token que
vence a los 180 días. Este cron lo renueva cuando le falta menos de un mes; si
Mercado Pago rechaza la renovación (el comercio revocó el acceso), desconecta la
cuenta y la tienda deja de ofrecer el pago online. Una vez por día:

```cron
15 5 * * * cd /home/<usuario>/omise-api && docker compose -f docker-compose.prod.yml exec -T backend node scripts/refresh-mp-tokens.js >> /home/<usuario>/refresh-mp-tokens.log 2>&1
```

Para que el botón funcione hacen falta `MERCADOPAGO_CLIENT_ID` y
`MERCADOPAGO_CLIENT_SECRET` (la app de la plataforma en Mercado Pago Developers),
con `<BASE_URL>/mercadopago/oauth/callback` como URL de redirección: tiene que
coincidir exacta con la cargada en la app, así que `BASE_URL` es mejor que sea un
dominio propio ([§4.5](#45-dominio-propio-cloudflare-tunnel)) y no un `ts.net`. Sin ellas el comercio puede igual pegar su token a mano.

---

## Actualizar el deploy

> [!note] El ciclo completo, con los datos de mica, está en `.claude/skills/deploy/`
> Este documento es la guía **reproducible** —sirve para cualquier máquina y por eso usa
> placeholders—. El runbook operativo del server que tenemos hoy (cómo entrar, qué correr
> antes de subir, qué verificar después, y qué falta resolver para automatizarlo) vive en esa
> skill, que queda fuera de git a propósito: tiene hostname y usuario concretos.

```bash
git pull
docker compose -f docker-compose.prod.yml build
docker compose -f docker-compose.prod.yml run --build --rm migrate
docker compose -f docker-compose.prod.yml up -d
```

Que el backend corra en hora argentina (`TZ` lo fija el `Dockerfile`). Tiene que decir
`GMT-0300`; si dice `GMT+0000`, el "hoy" de Estadísticas, los turnos de caja y los Excel
quedan corridos 3 h:

```bash
docker compose -f docker-compose.prod.yml exec backend node -e "console.log(new Date().toString())"
```

Parchear las imágenes base (los tags son flotantes):

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml build --pull
docker compose -f docker-compose.prod.yml up -d
```

El Funnel no hay que volver a levantarlo: `--bg` lo deja persistido y sobrevive a
los reinicios del contenedor y de la máquina.

---

## Renombrar los volúmenes o la base

Los nombres de `volumes:` en `docker-compose.prod.yml` están fijados con `name:`,
así que el stack se puede renombrar sin tocarlos. Renombrar **los volúmenes en
sí** es otra cosa: no hay un `docker volume rename`, hay que **copiar los bytes**
con el stack abajo. Lo mismo con el nombre de la base y del rol.

> [!caution] Esto es downtime y toca los datos
> El síntoma de hacerlo mal no es un error: Postgres arranca feliz contra un
> directorio en blanco y la API responde 200 con la base vacía. No empieces sin
> el backup del paso 1 verificado.

El caso testigo es el rename de `ecommerce_*` a `omise_*` del 2026-09-03, con la
base todavía en datos de prueba. Con datos reales, el paso 1 no es opcional.

**1. Backup, y verificarlo.** El `.gz` tiene que abrir y traer los `CREATE TABLE`:

```bash
cd ~/omise-api && ./scripts/backup-db.sh
gzip -t backups/omise-*.sql.gz && gzip -dc backups/omise-*.sql.gz | grep -c 'CREATE TABLE'
```

**2. Bajar el stack.** Sin `-v`, que borraría justamente los volúmenes:

```bash
docker compose -f docker-compose.prod.yml down
```

**3. Copiar cada volumen al nombre nuevo.** `docker volume rename` no existe; se
crea el destino y se copia adentro de un contenedor efímero que monta los dos:

```bash
for v in postgres redis; do
  docker volume create omise_${v}_data
  docker run --rm \
    -v ecommerce_${v}_data:/from -v omise_${v}_data:/to \
    alpine sh -c 'cd /from && cp -a . /to'
done
```

**4. Renombrar la base y el rol.** Solo si también cambiás `POSTGRES_DB` /
`POSTGRES_USER` en el `.env`. Van contra la base `postgres`, porque no se puede
renombrar aquello a lo que estás conectado, y el stack tiene que estar **abajo**:
un `ALTER DATABASE ... RENAME` falla si hay una sola sesión abierta contra ella.

```bash
docker run --rm -v omise_postgres_data:/var/lib/postgresql/data \
  -e POSTGRES_PASSWORD=irrelevante postgres:17-alpine \
  sh -c 'docker-entrypoint.sh postgres & sleep 8;
    psql -U ecommerce -d postgres -c "ALTER DATABASE ecommerce RENAME TO omise;";
    psql -U ecommerce -d postgres -c "ALTER ROLE ecommerce RENAME TO omise;"'
```

Después actualizá `POSTGRES_DB` y `POSTGRES_USER` en el `.env` del server. Ojo:
`ALTER ROLE ... RENAME` **borra la password** del rol si estaba guardada con
`scram-sha-256`, así que va seguido de un `ALTER ROLE omise PASSWORD '<la de
POSTGRES_PASSWORD>'` — si no, el backend arranca y no puede autenticarse.

**5. Levantar y verificar** que los datos están, no solo que el contenedor vive:

```bash
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml exec postgres \
  psql -U omise -d omise -c '\dt' | head
curl -s localhost:3001/health
```

**6. Recién con eso verde, borrar los volúmenes viejos.** Este es el único paso
irreversible; dejalos una semana si no hay apuro de disco:

```bash
docker volume rm ecommerce_postgres_data ecommerce_redis_data
```

---

## Qué cambia entre dev y prod

`docker-compose.prod.yml` **no es un override** de `docker-compose.yml`, y no
puede serlo: compose *mergea* las listas `ports:`, así que un override no tiene
forma de despublicar un puerto que el archivo base publica — y despublicar es
justamente lo que hay que hacer.

| | dev (`docker-compose.yml`) | prod (`docker-compose.prod.yml`) |
|---|---|---|
| Postgres | puerto `5432` en `0.0.0.0`, password `omise` | sin `ports:`, password de `.env` |
| Redis | puerto `6379` en `0.0.0.0`, **sin password** | sin `ports:`, `--requirepass` |
| Backend | puerto `3001` en `0.0.0.0` | `127.0.0.1:3001`, alcanzable sólo por `tailscaled` |
| TLS | no hay | Tailscale Funnel, certificado automático |
| Tenant | header o subdominio | **sólo** header `X-Tenant-Slug` |
| `TRUST_PROXY` | `0` | `1` (un salto: Funnel) — verificar, ver paso 5 |
| Logs | sin límite | rotación `10m` × 3 |

### Lo que había que arreglar para que esto funcionara

Nada de esto se manifestaba en desarrollo — `NODE_ENV=production` es un modo que
nadie corre en local, así que ninguno de estos caminos se ejercitaba nunca:

1. **Requests sin `Origin` se rechazaban con 500.** `shared/middleware/cors.js` trataba
   la ausencia de `Origin` como un origen no permitido cuando `NODE_ENV=production`.
   Pero una request sin `Origin` no es cross-origin: es curl, el `HEALTHCHECK` del
   Dockerfile, una navegación top-level del browser o un webhook server-to-server.
   Efecto: **el contenedor quedaba `unhealthy` para siempre** — eso pasa con o sin
   webhooks configurados, porque el healthcheck es parte de la imagen. Ahora pasan
   sin emitir headers de CORS. Lo que frena CSRF acá es `sameSite: "strict"` en la
   cookie, no ese filtro.

2. **No había `app.set("trust proxy")`.** Detrás de un proxy, `req.ip` era la IP
   del proxy, así que los cinco rate limiters de `shared/middleware/rateLimit.js` metían a
   todos los visitantes en un mismo balde — 200 req / 15 min **compartidos entre
   toda la tienda**. Ahora sale de `TRUST_PROXY`. Ojo con el tipo: Express
   interpreta un string como *lista de IPs*, no como cantidad de saltos, por eso
   `config.js` lo convierte a número.

3. **El lockfile estaba en `.gitignore`.** Ver abajo.

4. **Un origen rechazado devolvía 500.** `callback(new Error(...))` sin
   `statusCode` caía a 500, y en producción el `errorHandler` enmascara los 500
   como `"Error interno del servidor"` / `INTERNAL_ERROR`. O sea: el error de
   configuración más fácil de arreglar *si te lo dicen* llegaba al front sin
   ninguna pista. Ahora es **403 `CORS_ORIGIN_NOT_ALLOWED`**.

5. **Los 4xx se logueaban como `error`.** Con el 403 puesto, la línea de log
   seguía saliendo en el mismo nivel que una caída de la base — y cada 404 de
   `notFoundHandler` también. `shared/middleware/errorHandler.js` ahora elige el nivel
   por status: `warn` para 4xx, `error` para 5xx. Es el único cambio que toca
   todos los errores y no sólo CORS.

6. **`ORIGINS` vacía en prod rechazaba todo el panel, y la app arrancaba igual.**
   Ahora es obligatoria y el arranque falla si falta (ver el paso 3). De paso, la
   barra final se normaliza: `https://panel.com/` nunca hubiera matcheado, porque
   el header `Origin` del browser no la lleva.

7. **El preflight no se cacheaba.** Sin `maxAge`, el browser repetía el `OPTIONS`
   en cada request no-simple. Ahora ambos `cors()` mandan `Access-Control-Max-Age`.

8. **El host de la API se leía como slug de tenant.** `IGNORED_SUBDOMAINS` es una
   lista de tres nombres (`www`/`api`/`app`) y el subdominio le gana al header, así
   que cualquier dominio de ≥3 labels fuera de esa lista rompía **todo `/store/*`**
   con `TENANT_NOT_FOUND`, con el panel admin funcionando normal al lado. Ahora el
   host propio se descarta comparando contra `BASE_URL` (ver el aviso del paso 3).
   Con Funnel esto importa más que nunca: su hostname tiene cuatro labels.

Los primeros siete están cubiertos por `tests/production-mode.test.js`; el octavo,
por `tests/tenant-host-resolution.test.js`.

### El lockfile tiene que estar en git

El `Dockerfile` hace `COPY package.json pnpm-lock.yaml ./` y
`pnpm install --frozen-lockfile`. Con `pnpm-lock.yaml` ignorado, un `git clone`
en el server no lo tiene y **el build falla en el `COPY`**. Además, un lockfile
ausente vuelve `--frozen-lockfile` decorativo: cada build resolvería versiones
distintas, y "anda en mi máquina" deja de ser una broma.
