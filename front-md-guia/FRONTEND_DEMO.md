# Panel — modo demo

La demo pública del portfolio es un tenant con `isDemo: true`. Su admin tiene las
credenciales publicadas, así que el backend le rechaza algunas acciones. El panel no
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
| Catálogo | Subir fotos de productos, variantes y categorías | Crear y editar sin foto, activar, desactivar |
| Pedidos | Adjuntar comprobantes | Todo el ciclo: confirmar pagos, preparar, entregar, cancelar |

## Qué conviene mostrar

- Un aviso fijo arriba del panel cuando `tenant.isDemo` es `true`. Por ejemplo:
  "Estás en la demo: los datos se reinician cada noche y Equipo y Configuración son
  de solo lectura."
- En esas secciones, los botones de guardar y los campos de archivo deshabilitados,
  con el mismo motivo.
- Si igual llega un `DEMO_READ_ONLY`, mostrar `error.message` tal cual: ya está
  escrito para el usuario.
