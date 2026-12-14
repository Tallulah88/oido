# Fase 15 · Practicar, comprobar y volver a la música

Revisión de desarrollo sobre `5bb241a`. El historial pasa a la versión 7. Las canciones conservan los formatos nativos 1, 2 y 3. La aplicación no necesita servicios externos para practicar. Este documento explica las decisiones y las pruebas que deben conservarse al continuar el desarrollo.

## Una sesión desde el piano

1. En Inicio elige el tiempo disponible y un objetivo. La primera sesión es breve. Con el piano conectado prueba el pulso y la lectura de dos compases. Sin piano puedes devolver un motivo en pantalla, reconocer un silencio y producir un grado. El panel explica cada propuesta y permite cambiarla. Elige **Hoy solo tocar** para pasar directamente al repertorio si tienes una selección disponible.
2. Si procede una comprobación, intenta primero sin oír el modelo. Pedir ayuda resulta útil para aprender. El programa guarda la diferencia entre orientación y respuesta autónoma.
3. En una obra trabaja el enlace entre dos gestos. Prueba primero el apoyo previo y la llegada. A continuación vuelve al pasaje entero, sin la pista. Busca el mismo movimiento en otra tonalidad o en una obra distinta.
4. En la siguiente sesión intenta recuperar antes de releer la explicación. Si quieres comprobar expresividad, decide antes qué voz quieres destacar y compara lo que oyes al terminar. Postura, tensión, gesto, dedos y sonido real requieren tu observación o la de un profesor.

**Retomar** reconstruye el objetivo, las condiciones de la sesión y la selección musical que siguen siendo compatibles. La aplicación guarda un descriptor limitado, nunca un volcado de dispositivos o una grabación. Si falta la revisión de la obra o cambió el pasaje, comprueba la selección. Se empieza una toma nueva.

## Qué permite concluir una respuesta

| Pregunta | Dato utilizado | Cuándo se abstiene Oído |
|---|---|---|
| ¿Qué hice en el primer intento? | Una comprobación abierta antes de responder, con resultado y ayudas por separado | Una solución vista antes de contestar, una interrupción o una toma sin ataques no fabrican un fallo |
| ¿Qué puedo hacer en estas condiciones? | Ventana de respuestas independientes por ejercicio, nivel, modalidad y configuración efectiva | Estudio a tempo libre, práctica asistida, prueba de nivel y ejecución continua no se sustituyen entre sí |
| ¿Puedo recuperarlo? | Mismo material, mismo contrato, éxito independiente anterior, día y sesión distintos y al menos 20 horas desde la exposición aplicable | Una repetición, vista previa relevante o demostración puede aplazar la comprobación |
| ¿Puedo aplicarlo a otro ejemplo? | Familia nueva en el registro correspondiente y antecedente autónomo comparable en otra fecha y sesión | Sin cobertura de exposiciones, solo consta práctica. Una transformación superficial del mismo patrón no da una familia nueva |
| ¿He mejorado como músico? | Combina comprobaciones posteriores con otros fragmentos y tareas fuera del programa | Ni una ventana de aciertos ni una sola transposición pueden responder por sí solas |

La recomendación de lectura conserva la clave de la prueba a tempo libre. En ritmo conserva el modelo y el tempo. Las recomendaciones basadas en niveles preparados usan la configuración efectiva actual. Una prueba antigua sin esas condiciones queda en el historial sin forzar otra recomendación. Cambiar el registro del entrenamiento de notas aisladas no fragmenta la práctica de Aplicación.

El historial distingue la identidad del **material**, la **familia** de patrones y el **contrato** de evaluación. `learning-evidence.js` calcula tres huellas de 128 bits a partir de SHA-256. Para ritmo recoge familias de ataques. Para Canciones relaciona las vistas del arreglo y separa edición musical, intervalo, tramo y condiciones de ejecución. El registro general retiene hasta 1 024 exposiciones recientes, 4 096 familias y 256 comprobaciones. Al perder cobertura limita las afirmaciones de novedad. Los talleres de lectura y de motivos tienen registros acotados propios desde su introducción. Esto permite estimar novedad en esas actividades para un alumno que venía de una versión anterior.

En `progress.js` reparar un fallo y comprobar retención tienen fechas distintas. Una ayuda o un acierto anticipado no adelanta el escalón de repaso. El calendario de 1, 3, 7, 14 y 30 días es orientativo. La admisibilidad de una primera recuperación y el vencimiento del recordatorio se calculan por separado. Tras cambiar de nivel se conserva el historial anterior. Los totales y el estado de versiones anteriores se conservan sin atribuirles mediciones de ayuda que no tenían.

`workshop-catalog.js` mantiene hasta 144 resultados de taller y muestra los últimos ocho de la tarea. Distingue pantalla, instrumento y elección de oído. En lectura al piano solo una entrada MIDI íntegra puede aportar una comprobación independiente. La pantalla permite practicar alturas de oído y pulsos. El resumen de patrones nuevos y recuperaciones utiliza el contrato más reciente con respuesta autónoma. Cada fracción cuenta aciertos e intentos. Si faltan observaciones se explica lo que queda por comprobar.

## Mapa de cambios y pruebas de referencia

Las rutas de módulos de interfaz se entienden relativas a `public/js/` y las de pruebas a `test/`.

| Área | Decisión que conviene conservar | Regresión de referencia |
|---|---|---|
| Grados y armonía | `score.js` y `exercises.js` escriben las alturas por grado. `harmonic-model.js` y `harmony-workshop.js` separan línea de bajo, inversión y comprensión de la función. Cada posición comprobable tiene su resultado | `musical.test.mjs`, `progressions.test.mjs` |
| Nota o línea | `line-input.js` reúne ataques próximos antes de decidir el orden. Un acorde ambiguo no completa una sucesión de notas | `line-input.test.mjs`, `e2e_pedagogy.py` |
| Pulso y lectura | `short-reading.js` genera dos compases con una dificultad. `rhythm-evidence.js` busca el rasgo real. El aprobado general puede coexistir con una unión mal reatacada | `short-reading.test.mjs`, `rhythm-evidence.test.mjs` |
| Producir y trasladar | `ear-production.js` pide grados tras una referencia, tónica con demora, modos y motivos con o sin cambio de centro. Informa de intervalo, perfil melódico, registro y ritmo cuando se piden | `production.test.mjs`, `e2e_workshops.py` |
| Aplicación | `apply.js` ofrece dos motivos por pieza y baraja alternativas. `interpretation.js` conserva intenciones fuera de la nota y deja ensayar el transporte | `apply-motifs.test.mjs`, `e2e_pieces.py` |
| Sesión y continuidad | `practice.js` y `plan-view.js` utilizan el tiempo activo para ajustar bloques entre tareas. `continuation.js` valida la selección al regresar | `session-plan.test.mjs`, `continuation.test.mjs`, `e2e_plan.py`, `e2e_continuation.py` |
| Repertorio | `passages.js` busca la misma incidencia en una llegada comparable, con al menos tres ocasiones fiables, dos incidencias y sesiones en dos días. El ensayo local queda fuera de las estadísticas de obra | `passages.test.mjs`, `e2e_continuation.py` |
| Accesibilidad | `study-guide.js`, `keyboard.js` y `app.js` mantienen legibles la acción principal, la ayuda explícita y los controles por teclado | `study-guide.test.mjs`, `e2e_accessibility.py` |
| Historia y decisiones | `learning-evidence.js`, `model.js`, `progress.js` y `tools/learning-report.mjs` conservan días, condiciones y medidas ausentes | `learning-evidence.test.mjs`, `study-report.test.mjs` |

Al terminar una canción, `song-actions.js` determina la acción principal del informe. Una toma puede superar el mínimo global y merecer trabajo local. Si el problema de esta toma permite ensayar un enlace, Intro puede abrir el ensayo. En la primera nota de la pieza no hay apoyo anterior. Se puede aislar su compás a tempo libre y regresar al tempo y acompañamiento originales. Las demás opciones siguen disponibles. Un problema histórico que hoy no se ha repetido puede orientar el plan de estudio, pero no se presenta como fallo de esta toma. Durante un plan con límite de tiempo se permite cerrar el bloque sin obligar a repetir. En un bloque dedicado al enlace se ofrece volver a la frase completa. Pruebas en `song-actions.test.mjs`, `passages.test.mjs` y `e2e_plan.py`.

Los criterios completos y sus límites figuran en [RESEARCH](RESEARCH.md). El [protocolo individual](ESTUDIO-INDIVIDUAL.md) es voluntario. Las simulaciones verifican contadores y decisiones del programa. La eficacia en una persona requiere varias semanas de observación y material de contraste.

### Volver sin preparar la respuesta

Una dificultad recurrente que acaba de resolverse en una toma comparable queda pendiente de una vuelta posterior. Antes el plan podía empezar todas las sesiones volviendo a enseñar el enlace. Ese ensayo hacía imposible comprobarlo en frío dentro del mismo bloque. Ahora se distinguen tres momentos.

1. Si la entrada sigue costando, el plan puede proponer el ensayo local. Si hay varias, se da prioridad a las que siguen fallando.
2. Una vez que se toca sin incidencias en contexto, se deja descansar. El acceso manual a la canción sigue disponible. El plan puede proponer el pasaje completo si cabe, hay piano y el objetivo es Variada o Mi repertorio. Se requiere otra fecha y una separación mínima de 20 horas desde la exposición aplicable. Consultar el mismo arreglo, incluso otra sección o tonalidad, aplaza la propuesta.
3. Al abrir la toma se vuelven a comprobar la identidad, las condiciones, la sesión y la separación. El plan no indica dónde ocurrió la dificultad. El informe localiza la entrada después de tocar. Pedir ayuda, perder la posición o acabar antes de esa entrada no demuestra una recuperación. Un error posterior en otro compás no invalida por sí solo esa llegada.

Se mantienen los límites del registro y el criterio de retirada de la recomendación. Se necesitan dos retornos limpios tras la última incidencia, al menos uno diferido. La separación temporal de la entrada se distingue de la evidencia de retención de la obra entera. La primera puede comprobarse aunque una nota ajena al enlace hubiera impedido superar la frase en otra sesión. No se crea una segunda nota, ni se cambian el formato de progreso, el de canción o los umbrales de ascenso. Las pruebas son `session-plan.test.mjs`, `passages.test.mjs` y `e2e_plan.py`.

## De la partitura a la respuesta

- **Entrada única.** El JSON nativo se lee con comprobación de propiedades duplicadas. `validateSong` mantiene la semántica por versión. El kit generado lleva el mismo código musical y ofrece `--estricto` para campos desconocidos. Consulta [Transcripción externa](IA-TRANSCRIPCION.md). El validador no puede cotejar la transcripción con el original.
- **Ataques.** Una altura física compartida por dos voces conserva sus referencias gráficas. Una cabeza obligatoria sigue siéndolo aunque coincida con una opcional. Se distinguen opcionales anteriores, simultáneas y posteriores, se consumen por ocurrencia y se conserva la alineación con las obligatorias. Bloque, despliegue y ornamento se contrastan con los gestos escritos. El modelo comparte la expansión de la figura. Una realización alternativa puede merecer orientación aunque no permita certificar el gesto.
- **Tiempo.** `pieceClock` conserva una correspondencia creciente de partitura y tiempo interpretado. Integra cambios y curvas de tempo, calderones y swing con tratamiento recto de grupos irregulares. El recorrido elegido resuelve las visitas, cambios de sección y extremos. El porcentaje de tempo conserva fracciones. Un fragmento sin observaciones suficientes deja las medidas correspondientes sin valor.
- **Ligaduras.** Una prolongación escrita, la tecla observada y el posible efecto del pedal tienen representaciones independientes. Pulsar el pedal después de soltar la tecla no demuestra que siguiera sonando. La ligadura de fraseo continúa sin crear ataques ni alterar la duración escrita. Las pistas y la corrección por ataques no certifican legato, duración real ni digitación.
- **Corrección.** `assessment.js` detiene la reproducción desde la sesión antes de delegar el cálculo en un trabajador cancelable. La ruta rápida evita construir una matriz completa si la correspondencia ya es directa. La alineación general tiene un presupuesto de un millón de celdas, el trabajador termina como máximo a los 15 segundos y la alternativa síncrona limita la búsqueda a 4 096 celdas. Ante desbordamiento, error o cancelación se evita presentar una calificación parcial. La corrección no conserva el flujo MIDI en el progreso.

Pruebas clave en `musical-clock.test.mjs`, `optional-occurrences.test.mjs`, `gesture.test.mjs`, `sounding-route.test.mjs`, `tie-observation.test.mjs`, `tempo-feedback.test.mjs`, `assessment.test.mjs`, `e2e_songs.py` y `e2e_transpose.py`.

## Mantener una instalación recuperable

### Antes de usar una versión nueva con datos propios

1. Comprueba en la versión anterior que todo esté guardado. Conserva una exportación de los cambios pendientes. **No borres el perfil dedicado del navegador.** Cierra las ventanas de esa copia y espera a que se detenga su servidor.
2. Guarda por separado el programa anterior y el conjunto privado de la instalación que utilizas. La raíz de desarrollo puede tener otra carpeta de datos. Sigue el [procedimiento de copia privada](../README.md#copia-externa-y-recuperación). El script de la versión nueva trabaja sobre la raíz que lo contiene. Al ensayar la transición utiliza una réplica completa y cerrada de la instalación, con el código nuevo y los datos copiados. Verifica archivo e inventario y extrae a un directorio nuevo. Un ZIP privado debe permanecer en un destino privado.
3. Prueba en una segunda copia desechable de esa extracción. Comprueba niveles y totales, última sesión, selección del repertorio, número de ficheros, configuraciones y avisos. Reabre y compara. Si falta un arreglo o el historial resulta inesperado, conserva los originales y detén la transición. Un borrador antiguo sin identidad puede pertenecer a otra copia. Hay que confirmar la procedencia antes de compararlo.
4. Si necesitas volver atrás, usa el código anterior con la copia anterior intacta. Conserva aparte los datos nuevos. Mezclar código antiguo y un `progress.json` de formato 7 podría impedir leerlo. Una exportación de progreso por sí sola no recupera los archivos de canciones, las muestras ni el índice.

### Protecciones que no deben confundirse

| Protección | Qué comprueba | Recuperación |
|---|---|---|
| `lib/instance.mjs`, `tools/launcher.ps1` y `public/js/instance.js` | Identidad de la aplicación, carpeta de código, carpeta de datos, compilación y arranque | Si el puerto es ajeno o el código cambió, exportar el trabajo pendiente y reiniciar solo la copia adecuada. Una ventana obsoleta no debe escribir |
| `lib/data-owner.mjs` | Exclusión de escritores para la misma carpeta de datos, incluidos procesos en puertos distintos | Cerrar el propietario de forma normal. El mecanismo utiliza el sistema operativo y no exige borrar un archivo de bloqueo huérfano |
| `lib/storage.mjs` | Integridad previa al rescate, revisión por contenido, copia exacta del original, publicación temporal, rotación diaria separada | Una versión futura detiene la recuperación. Ante daño se conserva el original y se buscan copias válidas. Si falla el rescate se muestra recuperación en lugar de comenzar a cero |
| `public/js/store.js` y `progress-restore.js` | Borrador por instalación, revisión esperada, medidas de tamaño y presentación previa | Un acuse perdido solo se reconoce si el servidor tiene el mismo estado normalizado. Ante divergencia se conservan ambos. Una restauración con resultado incierto requiere comprobación |
| `lib/private-inventory.mjs` y `tools/backup-private.ps1` | Inventario privado, tamaños, sumas SHA-256, comprobación del ZIP y nueva comprobación de la extracción | Un ZIP antiguo sin manifiesto se puede inventariar. Esto no prueba que tuviera todos los archivos originales. Las credenciales y ajustes privados quedan fuera del repositorio |

El límite común es **4 000 000 bytes en UTF-8**. Incluye la revisión al publicar. `progress-format.js` prueba una representación compacta a partir de 2 200 000 bytes. `rows-1` usa máscaras de presencia y columnas fijas. Conserva nulos y campos conocidos, y utiliza el objeto completo si una fila contiene campos adicionales. No se puede cambiar el orden de columnas sin cambiar la versión del codificador. La API de lectura ofrece objetos normales. Conserva el original antes de intervenir en una migración.

**Conflictos.** Iniciar una descarga no prueba que exista el archivo en disco. Antes de pasar de un borrador local al historial remoto, el diálogo pide volver a seleccionar la descarga. Compara los bytes con la exportación en memoria, vuelve a comprobar que no haya cambiado la ventana antes y después de leer el servidor, y permite cancelar. El archivo seleccionado no se sube. Esta comprobación de igualdad es independiente de la copia privada con manifiesto.

A partir del 80 % se avisa del tamaño al guardar. Si el historial aún supera el límite tras compactar, la aplicación detiene los reintentos idénticos y permite exportar la memoria. El diálogo puede inspeccionar copias locales de hasta 16 MB. En exceso persistente se muestra un resumen de solo lectura. No se aplica una poda automática ni se garantiza guardar en disco lo que siga solo en memoria. Una sesión no equivale a una copia de seguridad.

**Copia alternativa.** `progress-review.js` solo recibe el contenido de un archivo que se ha abierto expresamente. Trabaja sobre una copia. Si un archivo v7 no cabe, puede proponer conservar en el original las listas antiguas de variantes que el motor actual ya no usa. Si falta espacio, considera contextos por antigüedad, con al menos 90 días sin actividad. Protege los niveles actuales y de reanudación, los contextos con preparación registrada, los presentes en sesiones o respuestas conservadas y las reparaciones pendientes. Informa de los contextos, fechas, observaciones y repasos que quedarían solo en el original. Mantiene los totales y el registro de exposiciones. Verifica el tamaño de la propuesta también tras volver a leerla. Si no alcanza el margen, se abstiene. La única salida posible es descargar otro JSON. El usuario conserva el archivo completo y decide si abre posteriormente la alternativa para restaurarla.

### Biblioteca y recuperación de operaciones

- `lib/song-catalog.mjs` lee hasta 300 ficheros del catálogo y avisa sobre exclusiones. La importación admite hasta 60 por lote y hasta 512 KiB por JSON. Se cotejan propuesta, destino, tamaño final, duplicados y cuota al confirmar. Un lote puede tener resultados distintos por archivo. Revisa cuáles entraron antes de volver a intentarlo.
- `lib/song-operations.mjs` conserva manifiestos de intención y copias por paso. La recuperación contrasta las huellas anterior y posterior. Ante cambios externos incompatibles no se sobrescribe el fichero. En el historial se pueden revisar las operaciones recientes y las incompletas, y reintentar un deshacer pendiente. Los manifiestos antiguos con adjuntos permanecen protegidos.
- `lib/song-index.mjs` guarda la identidad del arreglo y la revisión musical. Una edición musical intencionada puede conservar la identidad y abrir una comparación nueva. Si un cambio externo hace ambigua la atribución, se separan los historiales. Un traslado inequívoco puede asociarse expresamente y deshacerse sin editar el JSON. No se combinan dos historiales de forma automática. Una identidad sin verificar impide registrar una nota atribuida al arreglo.

Pruebas de referencia en `progress-integrity.test.mjs`, `progress-format.test.mjs`, `private-backup.test.mjs`, `song-library-integrity.test.mjs`, `instance.test.mjs`, `ai-kit.test.mjs`, `e2e_data.py`, `e2e_instance.py`, `e2e_recovery.py` y `e2e_song_import.py`.

## Sonido, MIDI y reloj

La vida de la ventana, la salida de sonido y el servidor local son distintas. `audio-client.js` y `lib/audio-lease.mjs` utilizan una ventana y una generación de autorización. Las renovaciones se solicitan cada cinco segundos y caducan a los veinte sin renovación. Al salir se pide la baja con un margen de dos segundos para recargas. **Liberar salida** solicita la devolución inmediata. La cola de cambios de ruta serializa el cierre con las demás operaciones. Estas cifras son plazos de software. No garantizan cuándo un controlador devolverá efectivamente el dispositivo.

`lib/output-probe.mjs` limita la búsqueda a la ruta declarada y exige configuración vigente, actividad y avance. Al terminar comprueba la recuperación de la ruta anterior. Una respuesta antigua no autoriza a cambiar ganancia ni a declarar un dispositivo disponible. El filtrado de eventos y las liberaciones distinguen origen, canal y guion. Los pedales de control dependen de la preferencia del usuario. Activar otro instrumento o una segunda monitorización exige una elección consciente.

La adaptación de IR compara la transferencia compleja con señales sintéticas. `ir-resample.js`, `ir-worker.js` y `tools/live-core.py` coordinan retardo de filtro y señal seca. La prueba de correspondencia entre motores no sustituye una medida acústica. No modifica ni valida las IR ni el preset privado del usuario.

`tools/live-host.py` toma la llegada y el drenado con reloj monotónico. La espera de cola equivale a drenado menos llegada. Se registra por separado una predicción de salida cuando el controlador ofrece una referencia. Las duraciones negativas incompatibles se cuentan como errores de reloj. `playback-clock.js` relaciona intercambios válidos con el reloj de la ventana y busca una muestra de ida y vuelta corta. En Web Audio espera correspondencias estables entre contexto y presentación. El cursor puede utilizar una estimación de reserva sin dar un diagnóstico de fase. El panel distingue cantidad de muestras, mediana, percentiles 95 y 99, máximo y errores. El tiempo de ida y vuelta al servidor no equivale a la latencia de tecla a auriculares.

## Comprobación física pendiente

**Estado**. No se ha comprobado el equipo físico con esta revisión. La presencia de un proceso de Edge después de cerrar una ventana no identifica por sí misma al propietario del dispositivo. No se debe cerrar ningún proceso de Edge o aplicación musical ajena para realizar esta prueba.

La siguiente comprobación es opcional, presencial y requiere la autorización de quien utilice el equipo. No forma parte de la batería sintética.

1. Anota destino físico, identificador de salida, controlador y versión, frecuencia efectiva, búfer, modo, motor y corrección. Usa el mismo destino en las dos rutas. Conserva el volumen y la corrección. Desactiva una de las monitorizaciones si hay dos. Emplea impulsos o notas sintéticas breves a nivel conocido. Anota cualquier diferencia que impida igualar condiciones.
2. Compara WASAPI compartido y ASIO. Repite al menos tres aperturas completas con cada ruta y una sesión sostenida por ruta. Registra aperturas rechazadas, fallos de configuración, cortes, desconexiones, cambios al pausar y al reanudar, latencias declaradas y percentiles disponibles. Un cambio de frecuencia o de controlador inicia una serie distinta.
3. Ensaya dos órdenes de apertura con una segunda reproducción **compartida** en el mismo destino. Abre primero Oído y después la segunda fuente. Repite en orden inverso. Anota si ambas se oyen, cuál falla y si la primera recupera el sonido al cerrar la segunda. Una segunda aplicación **ASIO** compatible constituye otra prueba independiente. Compartir con WASAPI y admitir dos clientes ASIO son capacidades distintas.
4. Desde una herramienta externa y sin nuevas llamadas a Oído, comprueba cuándo vuelve a estar disponible el destino a los **2, 5, 15 y 105 segundos** del cierre. Haz series separadas para **Liberar salida**, cierre normal de la ventana y salida inesperada de una instancia de ensayo controlada. Si abrir el segundo cliente altera la medición, usa un arranque independiente por instante y ciérralo después de cada intento. No abras de nuevo el diagnóstico durante esa espera. Anota baja de ventana, cierre confirmado o incierto del flujo, terminación del host y apagado del servidor cuando existan datos.
5. Interpreta cada resultado solo para esa combinación. Si la ruta compartida permite simultaneidad y una respuesta cómoda, es candidata para sesiones en las que también se usen otras aplicaciones. Si ambas rutas fallan, revisa primero la coincidencia del destino, el estado real de cierre y el segundo cliente. No atribuyas el bloqueo a Edge por descarte.
6. La medida física de tecla a auriculares exigiría capturar entrada y salida con reloj común, calibrar el retardo de captura y acordar previamente el montaje. No deduzcas esa cifra de un tamaño de bloque, de la telemetría digital o de una pulsación simulada.

| Ruta, versión y frecuencia | Orden de apertura | Arranque | Pausa y cortes | Cierre | 2 s | 5 s | 15 s | 105 s | Observaciones |
|---|---|---|---|---|---|---|---|---|---|
| WASAPI compartido | Oído primero | pendiente | | | | | | | |
| WASAPI compartido | Segunda fuente primero | pendiente | | | | | | | |
| ASIO y cliente compartido | Oído primero | pendiente | | | | | | | |
| ASIO y cliente compartido | Segunda fuente primero | pendiente | | | | | | | |
| Dos clientes ASIO | Ambos órdenes, en series independientes | pendiente | | | | | | | |

## Reproducción de las pruebas sin hardware

Trabaja en una copia de código aislada, sin el árbol privado `data`, sin muestras, sin IR personales, sin entorno del VST ni configuración del uso diario. Los scripts de pruebas de interfaz abren su propio servidor en un puerto libre y usan perfiles temporales. Ejecuta las pruebas desde la raíz de la copia sin pasar `--url`. El entorno de las comprobaciones incluye Node, Python, Playwright con Edge, NumPy, SciPy y SoundFile. No es necesario instalar paquetes npm. Se pueden ejecutar por separado.

```powershell
npm test
node tools/mutation-check.mjs
python -B test/score-gallery.py
python -B test/live-dsp.py
python -B test/ir-transfer.py
python -B test/soak.py
python -B test/soak.py --fixture-samples
```

Para reproducir el recorrido de navegador con datos desechables, comprueba que únicamente se ejecuten los scripts de la lista. La ejecución tiene que fallar ante una regresión.

```powershell
$pruebas = @(
  'e2e', 'e2e_pieces', 'e2e_songs', 'e2e_recovery', 'e2e_song_import', 'e2e_transpose',
  'e2e_audio', 'e2e_pedagogy', 'e2e_accessibility', 'e2e_continuation', 'e2e_instance',
  'e2e_workshops', 'e2e_plan', 'e2e_data'
)
foreach ($prueba in $pruebas) {
  python -B "test/$prueba.py"
  if ($LASTEXITCODE -ne 0) { throw "Falló $prueba" }
}
```

La galería contiene exclusivamente ejemplos construidos. Se comprueba que se puede llegar al último sistema mediante desplazamiento. Los ensayos de carga verifican guardados reales y recursos después del calentamiento. Las pruebas deterministas del DSP y del reloj utilizan entradas sintéticas y los recorridos de navegador emplean MIDI simulado. No confundir estos ensayos con horas de práctica real ni con la validación del hardware. Las pruebas de licencia, presets, render, instalación diaria, MIDI físico e integración con el instrumento real quedan fuera de esta batería.
