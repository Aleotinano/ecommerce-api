# Panel — modo demo

La demo pública del portfolio es un tenant con `isDemo: true`. Cualquiera entra
como su admin sin contraseña (ver "Entrar como invitado"), así que el backend le rechaza algunas acciones. El panel no
necesita lógica propia para que sea seguro, pero sí para que se entienda.

## Cómo saber si es la demo

`GET /auth/me` trae el dato en `tenant`:

```json
{
  "usuario": { "id": 1, "role": "ADMIN", "permissions": ["..."], "tenantId": 6 },
  "tenant": { "slug": "demo", "isDemo": true }
}
```

En cualquier otro tenant `isDemo` es `false`.

## Qué rechaza el backend

Todo con `403` y `error.code: "DEMO_READ_ONLY"`:

| Sección | Qué se bloquea | Qué sigue andando |
|---|---|---|
| Equipo | Altas, edición, cambio de contraseña | Ver la lista |
| Configuración | Guardar cualquier cambio, logo, costos de envío, atributos | Ver la configuración |
| Catálogo | Subir, cambiar o quitar fotos (también por link); eliminar; cambiar nombres y descripciones; pasar el cupo diario de altas (ver abajo) | Crear con cupo, editar precio/stock/categoría, activar, desactivar |
| Pedidos | Adjuntar comprobantes | Todo el ciclo: confirmar pagos, preparar, entregar, cancelar |

## Qué conviene mostrar

- Un aviso fijo arriba del panel cuando `tenant.isDemo` es `true`. Por ejemplo:
  "Estás en la demo: los datos se reinician cada noche y Equipo y Configuración son
  de solo lectura."
- En esas secciones, los botones de guardar y los campos de archivo deshabilitados,
  con el mismo motivo.
- Si igual llega un `DEMO_READ_ONLY`, mostrar `error.message` tal cual: ya está
  escrito para el usuario.

## Entrar como invitado

`POST /auth/demo`, sin body. Deja la misma cookie de sesión que `/auth/login` y
responde lo mismo (`usuario`, y `tenant` con `slug` e `isDemo`), entrando como el admin de la demo. Así la
contraseña no se publica: el login muestra un botón "Entrar como invitado" que llama
a este endpoint y sigue igual que un login normal.

Si no hay tenant demo, responde `404` con `error.code: "DEMO_NOT_AVAILABLE"`. Tiene el
mismo rate limit que el login.

## Textos y cupos

- **Nombres y descripciones** de productos, variantes y categorías no se pueden
  cambiar: `PATCH` con `name` o `description` responde `403 DEMO_READ_ONLY`. El resto
  (precio, stock, categoría, activo) se edita normal. En los formularios conviene
  dejar esos dos campos deshabilitados al editar.
- **Fotos**: ni al crear ni al editar. Mandar `img`/`imageUrl`, aunque sea `null` para
  quitarla, responde `403 DEMO_READ_ONLY`: el reset no repone las fotos.
- **Eliminar** productos, variantes y categorías responde `403 DEMO_READ_ONLY`. Para
  sacarlos de la tienda se desactivan.
- **Altas con cupo diario**: hasta 3 productos, 3 categorías y 3 variantes por día y por
  IP, con un tope global para toda la demo. Al pasarse responde `429` con
  `error.code: "DEMO_LIMIT_REACHED"` y un `error.message` listo para mostrar. Un alta
  que rebota por validación no gasta cupo.
- Lo que crean los visitantes se **borra** en el reset de la noche.
