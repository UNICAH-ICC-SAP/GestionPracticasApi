Consulta los [controles de seguridad, contratos de cuentas y pasos de puesta en marcha](./SECURITY.md).

## Columna de observaciones de secciones

Si una base existente devuelve `Unknown column 'detalle_periodo.observacion'`, ejecutar
`npm run migrate:secciones` en el entorno de la API que utiliza esa base de datos y
reiniciar el servicio. La migración agrega únicamente una columna `TEXT NULL` si no
existe; conserva los registros y puede ejecutarse nuevamente. Está incluida también
en el directorio generado por `npm run build`.

`sequelize.sync()` crea tablas faltantes, pero no agrega columnas a tablas existentes.

## Documentación, monografía y defensa

Antes de desplegar este flujo, ejecutar `npm run migrate:documentos` con la configuración
de la base del entorno correspondiente. Agrega `archivo.revision` y `terna.defensa`
como columnas JSON opcionales, sin crear tablas ni borrar documentos. Requiere también
la migración de observaciones de secciones si aún falta esa columna. El modelo de
disponibilidad existente se registra en el API bajo `/api/horario`.

Los alumnos entregan documentos 1–6; quedan pendientes de aprobación. Los docentes
asignados solo suben Solicitud de Práctica y Constancia de Finalización (7 y 8), que
quedan entregadas al verificar la subida en GCP. Los demás documentos pueden aprobarse
o devolverse para corrección. La monografía exige técnico → estilos → coordinador;
una corrección regresa al mismo revisor que la solicitó. Se conserva un historial con
actor, fecha y versión. Las monografías antiguas sin historial empiezan por técnico:
un estado antiguo «Entregado» no equivale a tres aprobaciones.

El coordinador busca y confirma franjas comunes desde la revisión de monografía.
Cada docente registra disponibilidad de fechas en **Mi Calendario > Defensa**, aparte
de su disponibilidad para clases. La agenda cruza las franjas de los tres miembros,
clases de los períodos de la fecha y otras defensas. Revalida al confirmar y bloquea
los docentes para evitar reservas simultáneas. La zona horaria es Honduras.

La visualización solicita `POST /api/files/download-url` en cada clic. Se valida
el acceso al alumno, el estado subido y los metadatos del objeto en GCP antes de firmar.
Nunca se utiliza `fileUrl` público o un enlace de Drive como sustituto. Las plantillas
7–8 usan `/api/files/template-url` con rutas permitidas; ya no se confunden con los
archivos de alumnos cuyos identificadores sean 1 o 2. Las credenciales GCP necesitan
lectura de metadatos y capacidad de generar URLs firmadas para el bucket configurado.

Todas las entregas del mismo alumno reutilizan su primera `userFolder` registrada,
incluidas correcciones y documentos entregados por docentes. El nombre actual del
alumno solo determina la carpeta cuando aún no tiene archivos registrados. Por ejemplo,
`0801199125021-ariel-calix-pruebas` se conserva aunque cambie su nombre en el catálogo.
Los nombres de archivo incluyen un UUID para evitar sobrescrituras. La selección de
carpeta ocurre en el servidor, bajo el bloqueo del alumno, y no acepta una ruta enviada
por el navegador. Esta regla no mueve archivos anteriores ni cambia las URLs de lectura.

## Importar carga académica desde PDF o Excel

En el menú de administrador, entrar a **Cargas Académicas > Importar PDF o Excel**.
Seleccionar el período existente y la carrera de destino, cargar el archivo y pulsar
**Analizar archivo**. La vista previa no escribe datos. Muestra errores de catálogo,
fechas y conflictos de horarios; permite seleccionar las filas válidas para confirmar.
La confirmación vuelve a validar y guarda toda la selección en una transacción.
Las cargas existentes se conservan y los horarios idénticos se omiten.

La opción **Todas las carreras** procesa el archivo completo. Cada asignatura se
asocia con todos los bloques donde existe en el catálogo, incluso si es compartida
por varias carreras. La vista previa muestra los códigos de carrera y bloques de
destino por fila. Se mantienen las validaciones de conflictos y duplicados entre
carreras. Para limitar la importación, seleccionar una carrera específica.

Se admite PDF SAP con texto (hasta 250 páginas) y Excel `.xlsx`, máximo 10 MB y
3000 asignaciones. Los PDF escaneados necesitan reconocimiento de texto previo.
**Descargar datos en Excel** convierte la vista previa del PDF a una tabla editable;
después de corregirla se puede cargar nuevamente. Sin vista previa, el botón descarga
el formato vacío con los encabezados requeridos. Los identificadores y las secciones
deben conservarse como texto para no perder ceros iniciales.

Los docentes activos y las asignaturas con bloques deben existir en el catálogo.
La importación genera un registro por día y bloque de la carrera seleccionada;
no crea días intermedios entre lunes y miércoles. El calendario actual admite lunes
a sábado. Las fechas y el campus se conservan en `observacion`; los calendarios
existentes siguen mostrando horarios por período, sin filtrar esas fechas particulares.

Requiere Node.js 22.3 o posterior, instalar dependencias con `npm ci` y disponer de
la columna `detalle_periodo.observacion` (ver migración anterior). Las rutas
`POST /api/cargas/importar/preview`, `/confirm` y `/excel` requieren sesión de administrador.

## Informe estadístico de inicio

`GET /api/dashboard/resumen` requiere una sesión válida de administrador y el permiso
`VIEW_HOME`. La ruta utiliza controlador y servicio; ambos niveles de acceso impiden
que docentes o alumnos consulten el informe general, incluso si tienen el permiso `VIEW_HOME`.
El informe de administración incluye todas las ternas. Los parámetros del navegador
no cambian el rol ni el alcance del informe.
La respuesta contiene únicamente datos agregados y fechas, sin archivos ni URLs de GCP.

`GET /api/dashboard/docente` requiere sesión de docente y el permiso `VIEW_HOME`.
Consulta únicamente las ternas asignadas al docente autenticado; ignora identificadores
de otros docentes enviados por el navegador. Agrupa las asignaciones por coordinador,
revisor de estilos y revisor técnico, con totales, ternas en curso, ternas en revisión,
listas para defensa y monografías pendientes del turno del docente. Las asignaciones
repetidas de una misma terna y rol no aumentan el conteo.

Una monografía pendiente del docente debe pertenecer a una terna en revisión, estar
subida y pendiente de aprobación, sin cambios esperando al alumno, y encontrarse en
la etapa que corresponde al rol de ese docente. Se consulta la última versión del
archivo; una sustitución aún no subida no recupera la aprobación ni la revisión de
una versión anterior. Los pendientes de otro revisor y las monografías ya aprobadas
para defensa no forman parte de ese contador. Los archivos antiguos sin historial
siguen comenzando por técnico, según las reglas de entrega y revisión.

`GET /api/dashboard/alumno` requiere sesión de alumno y el permiso `VIEW_HOME`.
Utiliza exclusivamente el identificador del alumno autenticado. Cuenta los ocho tipos
de documento de la pantalla de documentación: seis entregados por el alumno y dos
por docentes. Por cada tipo se toma el último archivo registrado. Los documentos sin
subida confirmada o con cambios solicitados se consideran pendientes; los subidos que
esperan aprobación o ya están aprobados se consideran enviados. Se muestra aparte
cuántos fueron aprobados y qué pendientes corresponden a alumnos o docentes.

El resumen personal indica la etapa actual de la monografía y consulta el docente
asignado a ese rol en la terna activa. Las observaciones proceden del historial de
revisión del archivo; diferencia el último cambio pendiente de los comentarios
históricos. No elige un revisor cuando hay varias ternas activas o una asignación
ambigua. Los envíos fallidos o incompletos nunca recuperan la aprobación de archivos
anteriores. Los perfiles de administración y docentes no pueden usar esta ruta.

El esquema actual no registra la realización ni la fecha de supervisión. El informe
devuelve `supervision.realizada: null` y muestra «Sin registro de supervisión»;
la Solicitud de Práctica y la Constancia de Finalización no prueban por sí mismas
que se haya efectuado una supervisión. Queda por definir la fuente de confirmación
antes de registrar o inferir ese estado.

El período vigente se determina por las fechas inclusivas y el día de Honduras.
Si no hay uno vigente, se muestra el próximo; si no hay próximos, el último finalizado.
Sin períodos registrados, se devuelve `periodo: null` y se conservan las estadísticas.
Las ternas no tienen relación con un período en el modelo actual: los indicadores
incluyen todos los registros accesibles, sin atribuirlos al período mostrado.

Los indicadores separan las ternas en curso (estado 2), en revisión (estado 3), listas
para defensa y ya agendadas (estado 4). Una terna está lista cuando su última monografía
está `UPLOADED`, `DELIVERED`, en etapa `defensa` y aún no tiene una defensa agendada.
Las revisiones se desglosan por técnico, estilos, coordinador, cambios solicitados,
entregas pendientes y registros pendientes de validación. Los archivos antiguos sin
historial no cuentan como aprobados para defensa. La disponibilidad horaria se sigue
validando al buscar y confirmar la agenda; el indicador representa aprobación académica.

El frontend consume la ruta mediante el slice `dashboard`, sus fetchers, reducers y
selectores. El administrador ve el informe general, el docente su informe por roles
y el alumno el estado personal de sus documentos y monografía, con fetchers y
selectores separados para cada perfil.
Se descartan respuestas anteriores, incluso al cambiar de perfil, y se limpian los
datos al salir.
No se crean tablas ni columnas para este informe; se utiliza el esquema existente.

## Las reglas convencionales para commits son las siguientes:

- chore: Cambios en tareas, configuración, y otros aspectos relacionados con el mantenimiento del proyecto.
- docs: Cambios en la documentación.
- feat: Nuevas características.
- fix: Correcciones de errores.
- style: Cambios que no afectan el significado del código (espacios en blanco, formato, punto y coma que faltan, etc.).
- test: Añadir o modificar pruebas.
