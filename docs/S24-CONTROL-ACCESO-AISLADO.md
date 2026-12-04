# Control de acceso alternativo · ensayo aislado S24

## Candidato

Base exacta `4676a5dc7482b6afaa6d0cf7630ccede965bd132`. Rama `codex/isolated-capability-4676a5d`. Primera compilación destinada a Netlify `9f374e6f6b04ea516e7b7d480e4e9e2d13b7fde6`. La superficie habilitada corresponde a S24 y sus recorridos de archivo, casos públicos y revisión empresarial. La habilitación de otras funciones de Terraqo requiere operaciones adicionales.

## Límite de acceso

La aplicación web aislada recibe el destino fijo del servicio, un secreto de transporte HMAC y una contraseña de perímetro. El preflight impide suministrarle una URL de base de datos, credenciales de proveedor o el secreto de Auth.js. El cliente Prisma bloquea cualquier acceso local en modo web. El servicio separado autentica la sesión del usuario y aplica las reglas de negocio existentes. Sus handlers verifican el método, la ruta, la consulta, la antigüedad de la petición, los encabezados de sesión y el resumen del cuerpo. El manifiesto de Next del servicio contiene 22 rutas. Las nueve funciones nativas de Netlify se inhiben en los dos modos aislados.

Una web comprometida podría actuar con una sesión válida que haya recibido dentro del catálogo habilitado. La firma de transporte identifica a la web. Los permisos del usuario y la vigencia de su concesión se resuelven en el servicio.

## Evidencia del 3 de diciembre de 2026

- La compilación local de Next en modo web terminó y se verificó que el acceso explícito al cliente Prisma se bloquea. La compilación privada terminó y pasó la comprobación del manifiesto.
- Pasaron las pruebas locales de entorno, catálogo GET, firma HMAC, vinculación de sesión, DTOs autenticados, navegación previa, ciclo de vida de blobs y bloqueo de funciones nativas. Las pruebas de los DTOs usan dependencias simuladas.
- Se comprobó el perímetro real de Netlify en los dominios canónico e inmutable del servicio mediante un artefacto señuelo sin acceso a datos. Las 24 combinaciones dieron el resultado previsto. El recibo local está en `.netlify/capability-operator/ingress-results.json`.
- La consulta en transacción de solo lectura y con TLS validado del destino sintético fijado por S24 dio 0 usuarios, 0 espacios y 0 invitaciones. Había 52 migraciones aplicadas y ninguna inacabada. El rol era `terraqo_staging_runtime`, sin membresías, superusuario, creación de roles o bases, omisión de RLS ni propiedad del esquema. El recibo local está en `output/capability-hosting/s24-baseline.json`.
- El verificador identifica un proyecto Supabase sintético. Los permisos observados allí no certifican los privilegios SQL de una instancia gestionada por Prisma.

## Aceptación HTTP y reversión

Para aprobar la ejecución hacen falta los identificadores y hashes de ambos despliegues, un inventario web sin credenciales de datos, la denegación del servicio ante solicitudes sin firma, los resúmenes de los bytes autorizados, la denegación al destinatario ajeno, el bloqueo del mismo enlace y URL del adjunto después de revocar y antes de su expiración, y un recibo de limpieza del mismo conjunto de fixtures. Ante un fallo, registrar la primera aserción fallida y volver a verificar los recuentos. El despliegue anterior del sitio web aislado y su configuración se conservan como punto de reversión. El ámbito del ensayo excluye staging compartido y producción.
## Incidencias del primer despliegue

El artefacto de prueba de `9f374e6` se publicó como `6b11febe04586f381bd816eb` en el servicio privado con credenciales sintéticas no válidas para la base. El digest del marcador coincidió. El servicio rechazó las lecturas sin firma. Una función background devolvió 202 a la admisión de la solicitud y el control positivo de salud firmado obtuvo 404. Ese despliegue no aprobó la admisión.

El commit `65d338a` separó el directorio de funciones nativas de ambos artefactos. El candidato `d380e662e514e1d12bd7ba31f395f166d7b1304b` añadió compilación Linux desde Git, fijación de identidad por sitio y marcador con el SHA suministrado por Netlify. Esta rama tiene una configuración específica de los dos sitios del ensayo. Promover esa configuración directamente a producción quedaría fuera del diseño.
