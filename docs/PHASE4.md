# Fase 4: enseñar lectura, ritmo y armonía sin mezclar evidencias

26/11/2026. Base recuperable: commit local `126f503`. Se mantienen el lanzador cotidiano y las rutas de sonido de fase 3. Las ampliaciones se ejecutan localmente, sin cuentas, servicios externos ni nuevas dependencias npm.

## Avances perceptibles

| Capacidad | Qué enseña y comprueba |
|---|---|
| Partitura y piano | Tres referencias por clave; después líneas/espacios, líneas adicionales y frases originales de tres notas. Sol, fa o ambas alternadas. Las presentaciones relacionan posición, nombre y tecla; las preguntas exigen altura/octava y orden exactos, sin reproducir su respuesta. |
| Pulso y ritmo | Imitación auditiva o lectura de 4/4. Negras, blancas, pares de corcheas, huecos internos y negras con puntillo. Cuatro pulsos de entrada, tempo configurable y respuesta en cualquier tecla. Se explican por separado cantidad, tempo y subdivisión. |
| Acordes avanzados | Séptima mayor, menor, dominante y semidisminuida, después de las tríadas. Componentes arpegiados, acorde completo y práctica de tres/cuatro clases de nota mantenidas. Todas las inversiones de cada estructura; exigir el bajo es opcional. |
| Aprender / recordar | Explicaciones y modelo; teclado interactivo dentro de la lección para lectura, ritmo y acordes. Probar no puntúa; es posible continuar sin hacer una prueba. |
| Práctica cotidiana | Tres bloques breves que incorporan lectura y alternan aplicación melódica/rítmica. Controles de pedal existentes, progreso por elemento desplegable, notas accesibles por teclado y botones visibles sin solapamiento en el viewport comprobado. |

Se amplían modalidades existentes en vez de crear varios minijuegos desconectados. Escuchar, localizar y tocar comparten las mismas alturas y el mismo instrumento. Una presentación enseña; una pregunta posterior comprueba, y una repetición explícita cuenta como ayuda.

## Investigación focalizada y sus límites

- [ABRSM Piano Sight-Reading Trainer](https://www.abrsm.org/en-gb/for-learners/apps-and-practice-tools/sight-reading-trainer): la descripción oficial propone detectar características y patrones antes de tocar y relacionar ritmo/altura. Se adopta el trabajo por referencias y distancias, no la copia de sus ejercicios.
- [ABRSM Aural Trainer](https://www.abrsm.org/en-jo/for-learners/apps-and-practice-tools/aural-trainer): describe repetición melódica/rítmica y reconocimiento de rasgos. Justifica combinar audición y ejecución en vez de limitarse a elegir nombres.
- [musictheory.net, pentagrama y claves](https://www.musictheory.net/lessons/10): referencia de notación estándar. Las geometrías se contrastan además con anclas especificadas independientemente en los tests: Do4 adicional en ambas claves, Sol4 en segunda línea de sol, Fa3 en cuarta línea de fa y Do2 con dos líneas adicionales.
- [Repp y Su, 2013](https://doi.org/10.3758/s13423-012-0371-2), *Sensorimotor synchronization: a review of recent research (2006–2012)*: título/resumen verificados en Europe PMC, PMID 23397235. Distingue coordinación con ritmo externo de otros aspectos de ejecución. No se atribuye a esa consulta una lectura del artículo completo ni una validación de nuestros márgenes.

Los resultados oficiales de ABRSM se verificaron por sus descripciones indexadas; la descarga directa de algunas páginas excedió el límite de redirecciones. No se afirma haber utilizado esas aplicaciones ni demostrado su eficacia. Se conserva la investigación de práctica distribuida/variada de la fase anterior; no se repite una revisión académica extensa sin una decisión nueva que lo necesite.

**Conclusión práctica:** enseñar antes de evaluar, combinar patrones y referencias con ejecución, y separar fluidez inmediata de retención. La eficacia personal a semanas/meses sigue sin comprobarse: la aplicación recoge datos útiles, no diagnostica aprendizaje humano a partir de una simulación.

## Personalización realmente contextual

Se encontró que la preparación ya filtraba contexto, pero selección por ítem, fechas de repaso, recomendaciones diarias, algunas explicaciones y consejos aún podían usar acumulados globales. Un buen resultado en una tonalidad/modalidad podía ocultar dificultades en otra.

Ahora todos esos usos consultan el contexto actual, con nivel explícito:

- Tonalidad fija/variable, frecuencia de cambio, cadencia, registro y octava cuando son pertinentes.
- Modalidad de intervalo, inversiones y exigencia de bajo.
- Longitud/nivel melódico; clave de lectura; modo y tempo rítmicos.

Las cifras globales se conservan, pero se etiquetan como históricas y no orientan otro contexto. La exposición en otro contexto no reinicia el intervalo limpio del actual. Una variante solo se clasifica como nueva respecto a un contexto donde ya hay éxito independiente; eso no acredita transferencia a repertorio.

**Límites explícitos:** máximo 32 contextos por ejercicio, 500 respuestas detalladas, 20 observaciones por ítem y 128 variantes. Al expulsar un contexto antiguo se conservan los totales, no una memoria adaptativa ilimitada. Los contextos muy específicos pueden tardar en reunir evidencia; es preferible mostrar incertidumbre a sumar éxitos incompatibles.

La ventana reciente se adapta hasta 200 registros. Las 30 referencias de ambas claves necesitan 150 respuestas independientes para el criterio vigente; el límite anterior de 120 lo hacía inalcanzable. Un perfil correcto ahora puede alcanzarlo sin reducir el criterio.

### Migración conservadora a formato 4

Se conservan ajustes, niveles, totales, sesiones y datos históricos. Los contadores contextuales se reconstruyen solo desde respuestas detalladas con contexto y nivel conocidos; no se reparte por conjetura todo el historial global. Un registro sin nivel no se convierte automáticamente en evidencia de nivel cero.

Las etiquetas anteriores de retención/variante quedan como `historicalKind`; no se presentan como comprobaciones calificadas por las reglas nuevas. Una exposición antigua de nivel desconocido se trata conservadoramente al reconstruir el intervalo. El progreso reciente del formato 3 pertenece al nivel actual porque el controlador lo vaciaba al cambiar de nivel; las respuestas detalladas conservan su propio nivel.

La normalización es idempotente y rechaza versiones futuras sin sobrescribirlas. El almacenamiento conserva el original reparado/migrado y mantiene sus controles de conflicto, caché offline y copias diarias.

## Evaluación musical y temporal honesta

### Lectura

Se exige la nota completa, no solo su clase de altura. Las frases varían pasos, saltos, dirección y repeticiones dentro del registro. No se anuncia un acierto parcial que revele la frase. Tras el primer error se explica la posición sin reproducir audio; revelar o pedir pista sí muestra/escucha el modelo.

El grabado es deliberadamente limitado: notas naturales y ritmo libre en lectura, una sola clave por pregunta. No incluye alteraciones, armaduras, dos manos simultáneas ni importación de una partitura. El lector accesible describe posiciones sin dar nombres de respuesta durante la evaluación.

Bravura se distribuye sin modificaciones bajo SIL OFL, junto a `public\fonts\LICENSE.txt`. Revisión oficial `37b194378b710cc40e406ab6c4b07608bb9548ae`, archivo de 889.228 bytes, SHA-256 `CDF0F893EE1FDB64B7F6713D71EE0DCFC349C0AC01429A8E451B01A9E79F5F3B`. No hay CDN ni framework de grabado; cargar la fuente falla explícitamente si falta.

### Ritmo

El primer ataque fija el origen; se ajusta un período medio a los ataques esperados y se comparan separaciones relativas. El margen del período es ±12 %; la desviación máxima entre ataques admite el mayor de 0,16 pulsos y 40 ms. Se distinguen cantidad incorrecta, tempo y subdivisión.

La toma permanece abierta durante 4,4 pulsos desde el primer ataque, aunque ya se haya recibido el número esperado; así se detecta un ataque adicional al final. Eventos no finitos, antiguos, no crecientes o implausiblemente futuros no forman una respuesta. Cambiar de pregunta, repetir, pausar, salir o cambiar de lección cancela la toma y su temporizador.

En modo lectura solo suenan los pulsos de entrada. La aceptación se abre después del último clic, **antes** del siguiente tiempo fuerte: tocar ligeramente antes del downbeat no pierde el primer ataque. Esto se aplica también al reintento, repetición y reanudación. Al escuchar un modelo, se espera su compás completo, incluido un último intervalo sin ataque.

Estos tiempos proceden de eventos recibidos, no de audio acústico. No se califican releases, articulación, pedal, duración de nota, silencio acústico ni sincronización del primer ataque con un reloj externo. Un silencio y una nota mantenida con los mismos ataques pueden resultar indistinguibles. No se presenta esta modalidad como dictado rítmico completo o calibración de latencia.

### Acordes

Las séptimas tienen cuatro clases distintas y hasta tercera inversión. La evaluación permite duplicaciones de octava, pero estas no completan una séptima de tres clases. El controlador espera las clases mantenidas y un breve asentamiento de 160 ms; no exige un orden de llegada. Si se activa la inversión exacta, compara la clase de la nota realmente más grave.

El modelo dominante se explica como estructura; no se afirma evaluar su función dentro de una progresión. Los nombres de las teclas de feedback se acortaron para evitar repetir una etiqueta larga de acorde sobre varias teclas adyacentes.

## Defectos encontrados, no solo pruebas verdes

Una revisión independiente acotada encontró dos fallos nuevos: el primer ataque de lectura rítmica podía perderse al entrar en el downbeat, y el desglose de errores rítmicos estaba dentro de una rama que nunca lo ejecutaba. Se corrigieron y se añadieron comprobaciones de entrada temprana y estadísticas contextuales.

El E2E existente descubrió además que pausar una respuesta ya revelada de oído funcional y reanudarla llamaba al guion sin sus opciones requeridas. Ahora conserva confirmación y puntuación y vuelve a reproducir el modelo correctamente.

La inspección de capturas detectó controles ocultos por contracción del contenedor y botones de la explicación fuera de la vista. Se preservó el contenido mínimo, compactaron las nuevas pantallas y añadieron límites geométricos de viewport. No se hizo un rediseño estético completo.

También se corrigieron errores de los propios tests: predicados que necesitaban `eval` prohibido por CSP y una asignación de función ligada que Playwright ejecutaba accidentalmente. No se relajó la seguridad ni se ocultaron errores para conseguir verde.

Un ensayo de saturación con preguntas generadas y cambios válidos de contexto produjo 1.928.530 bytes antes de añadir días y sesiones. Con años de historial, el límite HTTP anterior de 2 MB rechazaba progreso legítimo aunque cada componente estuviera acotado. Solo la ruta de progreso admite ahora hasta 4 MB; las demás peticiones conservan sus límites. La regresión guarda/lee un historial válido de más de 2 MB y verifica que una petición excesiva sigue rechazándose sin cambiar la revisión.

Esa prueba descubrió además que, después de un rechazo por tamaño, reutilizar su conexión podía causar un reset en una petición posterior. La respuesta 413 declara ahora cierre de conexión; la regresión continúa con lectura íntegra y cierre normal del servidor. No se elevan límites globales ni se oculta la petición rechazada.

## Evidencia reproducible

- `npm test`: 53 pruebas, incluidas todas las regresiones anteriores, lectura en ambas claves, 1.800 casos rítmicos con jitter/offset/tempo, séptimas/inversiones, aislamiento de contextos y migración idempotente.
- `node tools\mutation-check.mjs`: once defectos deliberados detectados en copias temporales. Los cuatro añadidos atacan mezcla de historial contextual, octava de lectura, ataques extra y tempo arbitrario.
- `python test\e2e.py`: Edge y grafo de muestras reales, siete ejercicios, enseñanza interactiva/teclado, lectura silenciosa/octava/frases, toma de compás/ataques extra/cancelación, entrada antes del downbeat, desglose contextual, práctica diaria y regresiones de pedales, pausa/confirmación, conflicto/exportación y recuperación. Respuestas, desconexión y pedales son simulados; archivos y perfiles aislados.
- `tools\live-env\Scripts\python.exe test\live-dsp.py`: once comprobaciones del DSP retenido, sin abrir salida física.
- `python test\soak.py`: 8.000 eventos MIDI simulados, 4.000 notas del grafo Web Audio, 40 guardados/cancelaciones; delta observado del heap JS de 98.097 bytes, cero voces/teclas/borradores pendientes y cero mensajes físicos atribuidos a la simulación. No es una medida de toda la memoria de Edge ni horas de interpretación.

El estrés previo de 30.000 interacciones MIDI y 10.000 respuestas continúa en la batería Node. No se sustituye una medida física por más casos sintéticos. Las capturas de `test\out\phase4-*.png` muestran el resultado renderizado, no pulsaciones humanas.

El progreso real se comprobó en lectura: conserva sus totales y su migración es idempotente. Las huellas del progreso y de las preferencias originales permanecieron idénticas durante la validación final; el uso cotidiano hará la migración normal con backup, no la hicieron los tests aislados.

El motor de sonido no se sustituyó ni se repitió la investigación de seis rutas. El servidor añade el MIME de la fuente, identifica esta versión y admite progreso legítimo más grande. Las medidas VST/USB de 120 s y las limitaciones del host de fase 3 siguen siendo **evidencia de aquella fase**, no una medición nueva de esta. No se tocó el Warm original, el snapshot privado, las canciones de Cantabile, APO ni el dispositivo predeterminado.

## Comprobación física breve pendiente

1. Encender el piano, tocar/soltar tres notas y accionar cada pedal; comprobar mensajes reales y pares en Ajustes → Ver diagnóstico.
2. En Partitura y piano, probar Aprender / recordar en sol y fa; pasar a una pregunta sin pista y tocarla. Confirmar octava exacta y comodidad de lectura desde el banco.
3. En Pulso y ritmo, empezar a 80/min: cuatro ataques regulares tras la entrada, luego uno adicional al final. Probar lectura entrando ligeramente antes del tiempo fuerte. Confirmar que feedback, tiempo de espera y tolerancias son comprensibles.
4. En acordes, mantener tres notas de una séptima y duplicar una octava: no debe puntuar; añadir la cuarta clase. Comparar inversión opcional.
5. Escuchar ambas salidas por separado con volumen físico bajo. Si se desea una medida tecla–ataque acústico, usar una captura sincronizada con medios adecuados; la recepción MIDI, el callback y el tamaño del búfer no la sustituyen.

Ninguno de estos pasos se ha realizado con las manos del usuario durante esta fase. Tampoco se han acreditado horas de interpretación, corte eléctrico real, calidad perceptiva ni mejora de lectura/oído después de semanas. Un uso breve real permitirá ajustar tolerancias, legibilidad y selección con evidencia que no puede obtenerse aquí.

## Decisiones de inversión y continuación

Se implementaron lectura natural progresiva, ritmo por ataques y séptimas porque proporcionan capacidades nuevas verificables sin alterar el sonido consolidado. Se conservó el dictado melódico de 3–5 notas, corrigiendo la longitud de su modelo de enseñanza según el nivel.

Se aplazan el gran pentagrama a dos manos, lectura cronometrada conjunta y duración/pedal rítmicos: valiosos, pero necesitan una respuesta temporal/polifónica y validación física propias. Se aplaza importar partituras arbitrarias para no convertir un grabador limitado en un parser engañoso. Dictado largo, progresiones/funciones armónicas y repertorio son candidatos posteriores; las séptimas actuales no se venden como esa capacidad.

No se añade ML ni una simulación sofisticada del olvido sin datos longitudinales. No se sustituye Node/Edge ni se crea un framework de plugins. `musical.js` y `notation.js` separan lógica comprobable del controlador; extraer más controlador merecerá la pena cuando haya otra interacción compleja o un defecto que lo justifique.

Para comparar otra implementación, usar checkout/worktree y `--data-dir` separados. Conservar código, progreso y perfil actuales, y restaurar una copia de formato compatible **solo en el entorno aislado**. No ejecutar una versión antigua sobre el formato 4. Git local excluye datos, logs, muestras, IR y preferencias/licencias personales; no sustituye una copia de seguridad del equipo.
