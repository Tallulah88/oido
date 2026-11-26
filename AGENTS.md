# Continuar Oído

Aplicación personal local para Windows y Yamaha CLP-825; código en este repositorio, datos y recursos personales fuera de Git. Repositorio **público**: `origin` = https://github.com/Tallulah88/oido (cuenta personal Tallulah88, rama `master`).

## Commits y sincronización (criterio permanente)

- En cada hito relevante, tras las comprobaciones correspondientes (`npm test` y las pruebas del área cambiada), crear un commit descriptivo y hacer `git push origin master` (y `--tags` si hay etiquetas). No acumular fases enteras sin sincronizar ni reescribir historial publicado.
- Publicar solo como **Tallulah88**: antes de crear repositorios o forzar operaciones, comprobar la identidad. En este equipo `gh` está autenticado con otra cuenta (`jpastoal`, vía `GH_TOKEN`); no usarla para este repositorio.
- El repositorio es público. Antes de cada commit revisar `git status`/`git diff --cached`: nunca añadir `data\`, `public\samples`, `public\ir`, IR propias, preferencias/estados/presets de Pianoteq, `tools\live-env`, `test\out`, tokens, licencias ni rutas/datos personales. Si algo se cuela, no hacer push y corregirlo antes.
- Lo privado se respalda con `tools\backup-private.ps1` en un destino fuera del repositorio, nunca en GitHub.
- Mantener el README útil para terceros (clon limpio sin Pianoteq → «Sonido básico») y la licencia MIT (`LICENSE` sin añadidos para que GitHub la detecte; avisos de terceros en `THIRD_PARTY_NOTICES.md`).
- Push en este equipo: `origin` hace fetch por HTTPS público y push por SSH (`git@github-oido:Tallulah88/oido.git`), alias de `~\.ssh\config` con la deploy key `~\.ssh\oido_deploy_ed25519` (escritura solo sobre este repositorio). `ssh -T github-oido` debe responder «Hi Tallulah88/oido!». Identidad de commits local al repositorio: «Oido local <oido@localhost>». En otro equipo: clonar por HTTPS y crear una nueva deploy key en Settings → Deploy keys.

## Contexto técnico

- Leer `README.md`, `docs\DECISIONS.md`, `docs\PHASE3.md`, `docs\PHASE4.md`, `docs\PHASE5.md` y `docs\PHASE6.md` según el área que se vaya a cambiar. Los informes anteriores son históricos, no el estado actual de todas las capacidades.
- Mantener **Shigeru Kawai SK-EX Warm original** sin cambios. Salidas como perfiles con nombre en `settings.profiles` + `settings.profile` (esquema 5, `public\js\audio-profile.js`, migración en `model.js`): motor (live/standalone/samples/midi), API, dispositivo, búfer, frecuencia, IR, `gainDb`, monitorización. Ningún perfil supone auriculares/altavoces/piano; la entrada MIDI es independiente. No codificar nombres de dispositivos en la lógica; las pruebas de hardware usan variables `OIDO_TEST_*` (ver `docs\PHASE6.md`).
- Niveles: ganancia en dB tras la IR, techo 1,0 solo como red de seguridad contada (`ceilingClippedSamples`); sin compresor/limitador ni cambios al preset. Cambios de nivel se justifican con `tools\live-levels.py` (offline, silencioso; ver `docs\PHASE7.md`), nunca reproduciendo fuerte por altavoces/auriculares. Cambiar solo la ganancia usa `/api/live/gain`, sin reabrir el stream.
- Política MIDI única (`public\js\midi-events.js` y `tools\live-core.py`): reenviar notas, pedales 64/66/67, CC88 y pánico; descartar y contar el resto. Un mensaje irrelevante nunca debe hacer fallar un lote ni tumbar el motor (causa de «Directo no disponible» con CC19/CC88).
- Latencia: informar solo cifras digitales (latencia declarada por el driver y tiempos del host) etiquetadas como tales. **No medir con el micrófono de la webcam** (decisión del usuario). La sensación real se registra con la valoración guiada de «Comprobar piano». No cambiar ajustes del driver Yamaha ni del sistema sin aprobación.
- Las preferencias de Pianoteq contienen licencias. No imprimir, copiar a documentación ni versionar sus valores. Usar `tools\prepare-pianoteq.ps1` y modo solo lectura.
- No adoptar, matar ni modificar procesos/canciones/configuraciones de otras aplicaciones. El servidor administra solo su standalone privado y su árbol JSONL `lib\live-host.mjs` → `tools\live-host.py`. Esperar cierre completo al cambiar de motor.
- `npm test` es aislado. `python test\e2e.py` crea servidor, perfil y archivos temporales. No dirigir `--url` al servidor cotidiano.
- `test\hardware.py` es opcional, usa el servidor :8765 y termina una vez el proceso privado identificado. No significa validación de tecla física ni de latencia audible.
- `test\rendering.py` usa una biblioteca temporal; el render completo requiere cerrar Oído y conserva la biblioteca anterior.
- Las revisiones de progreso son tokens de contenido, no enteros. Preservar borradores offline, rechazar conflictos y mantener las copias originales.
- La caché del navegador no es un sistema multiventana: no sustituir un borrador pendiente ajeno ni anunciar una copia local si falló la escritura. El servidor sigue siendo la autoridad para las revisiones.
- Validar cancelaciones y cambios rápidos: no puntuar preguntas interrumpidas ni permitir que una introducción/temporizador antiguo altere otra sesión.
- Diferenciar ayuda, preparación inmediata y retención; no volver a introducir un umbral motor obligatorio como medida de dominio auditivo.
- Preparación y evidencia deben conservar el contexto (tonalidad, modalidad, registro, longitud). Registrar exposición también si se abandona o repite una pregunta; no inventar retención del historial anterior.
- Formato 4: recomendaciones/repasos/introducciones usan `contexts[scope]`, con sufijo `|level:N` y máximo 32 contextos por ejercicio. `items` conserva totales históricos, no evidencia intercambiable. Migrar solo contexto/nivel conocidos; las etiquetas anteriores se conservan como `historicalKind`.
- Lectura: notas naturales, claves de sol/fa alternadas, altura/orden exactos y ritmo libre. La pregunta y los errores iniciales son silenciosos; la pista sonora explícita es asistida. No presentar el grabado limitado como importador de partituras ni gran pentagrama.
- Ritmo: evaluar ataques y período medio, no releases/pedal ni primera entrada contra audio no calibrado. Conservar el compás completo para detectar ataques extra. En lectura abrir la entrada después del último clic, antes del siguiente tiempo fuerte, también al repetir/reintentar/reanudar. Cancelar tomas/temporizadores al abandonar, repetir, pausar o cambiar de lección.
- Acordes: esperar tres/cuatro clases de altura distintas mantenidas; duplicar una octava no completa una séptima. El bajo real es opcional e independiente del orden de llegada MIDI.
- Bravura local sin modificaciones, SIL OFL: conservar `public\fonts\LICENSE.txt`. Las capacidades nuevas deben esperar a cargar la fuente o mostrar un error explícito.
- `node tools\mutation-check.mjs` modifica solo copias temporales. `python test\soak.py` usa Web Audio real con eventos simulados: no ejecutarlo durante mediciones de endpoints ni llamarlo prueba humana de larga duración.
- El diagnóstico MIDI real no incluye `simulate()`. Nunca usar sus timestamps, un RPC o el tamaño del búfer como latencia audible.
- La comprobación guiada es efímera. Solo cuenta ciclos de pulsación y liberación desde la ruta de puertos MIDI; un ensayo por inyección en `_msg` comprueba integración, no que un pedal físico funciona.
- Entornos Python y presets/estados privados del experimento `tools\live-*` están excluidos de Git. Revisar nombres de archivos antes de añadir cambios.
- El snapshot Warm está en `%LOCALAPPDATA%\Oido\runtime\live-warm`; puede contener licencias. Verifica hash, versión y 2.297 parámetros nativos. No imprimirlo ni reconstruirlo cambiando el default del usuario automáticamente.
- El host en vivo protege contra escritura las preferencias originales mientras está activo. Antes de abrir/editar otra instancia musical, usar muestras/auriculares o cerrar Oído y esperar su autoapagado. Un snapshot incompatible debe fallar explícitamente.
- El directo usa IR finita a 44,1 kHz, completa y con escala compensada; `irPath=""` significa bypass explícito. No sustituir el filtro seleccionado ni remuestrear sin investigar/validar primero.
- `liveEvents()` transmite cada par original on/off; no reutilizar el resultado ya contado de `schedule()`. Los guiones cuentan solapamientos; un reataque MIDI vivo sigue siendo una tecla pulsada. El teclado virtual usa canal 15, separado del guion.
- `tools\live-env\Scripts\python.exe test\live-dsp.py` y `tools\live-probe.py` validan DSP/modelo real sin salida física. `test\live-integration.py --seconds 120` abre audio real y requiere exclusividad de pruebas sonoras. No solaparlo con Edge/soak ni sobrescribir un informe anterior que aún necesite conservarse.
- Al terminar, cerrar servidores y pestañas temporales. El lanzador cotidiano usa autoapagado.
