# Oído: decisiones, experimentos y límites

Registro de la segunda fase, 26/11/2026. Distingue pruebas reales, simulaciones y estimaciones. El objetivo es una herramienta utilizable, no afirmar perfección ni atribuir a una prueba más evidencia de la que proporciona.

## Decisiones reconsideradas

| Decisión inicial | Revisión y resultado |
|---|---|
| «Funciona» como criterio suficiente | Se provocaron fallos de persistencia, solicitudes simultáneas, cancelaciones, cambios de salida y cierre del motor. Se conservaron regresiones. |
| Pianoteq escuchaba también el USB nativamente | Permitía duplicar notas o seguir sonando con la monitorización apagada. La copia privada elimina suscripciones MIDI; el navegador es la única ruta de entrada de Oído. |
| Guardar todo el estado sin comprobar versión | Una ventana vieja podía borrar el avance de otra. Ahora se serializan/coalescen escrituras y se usa `If-Match` con una huella del archivo, válida también tras reiniciar. |
| Contador de revisión suficiente | No detectaba una edición externa que conservase el contador. Se sustituyó por una huella SHA-256 del contenido. El contador embebido queda como metadato, no como protección. |
| Cuatro segundos obligatorios para dominar un nivel | Confundía reconocimiento, búsqueda de tecla y ejecución. Se eliminó como requisito; se exige precisión independiente por elemento. |
| Resultado inmediato equivale a aprendizaje duradero | Se distinguen preparación y repaso. Fechas de revisión heurísticas; no se afirma retención sin comprobarla en otros días. |
| «1,5 ms» como latencia del instrumento | Solo describe el búfer. La confirmación de una petición y la latencia audible completa son magnitudes distintas. |
| Convolución de muestras equivalente al directo | No lo es: faltan capas dinámicas, resonancia simpática y modelado completo de pedales. La interfaz y documentación explican el motor efectivo. |
| Render offline inocuo para preferencias | El helper anterior no especificaba solo lectura. Se corrigió: preferencias privadas sin MIDI nativo, `--prefs-read-only`, temporales limpiados y biblioteca anterior conservada. No se atribuye a esto, sin prueba, el antiguo cambio de fecha de preferencias. |

## Arquitectura conservada, no dogma

Se mantiene servidor Node sin dependencias, interfaz local de Edge y Web MIDI/Web Audio. Funcionan en este equipo, facilitan iteraciones y no necesitan empaquetado adicional. Electron/Tauri o una GUI nativa no se consideran inferiores: aportarían otras capacidades, con coste de distribución e integración que hoy no compensa.

Se separaron el modelo/migración (`model.js`), transporte y borradores (`store.js`), archivos (`lib\storage.mjs`), validación de IR (`lib\wav.mjs`) y programación MIDI (`midi-events.js`). Esta última se comparte entre servidor y salida MIDI nativa: no hay dos algoritmos distintos para resolver notas solapadas.

La interfaz principal sigue siendo relativamente grande. Es aceptable con cuatro ejercicios, pero conviene separar el controlador de práctica si se añade otro tipo de interacción sustancial. No se creó un framework de plugins, microservicios ni bases de datos innecesarias.

## Audio: alternativas contrastadas

**Directo actual:** Pianoteq Stage privado → TOPPING ASIO, con SK-EX Warm completo y sin modificaciones. La referencia JSON-RPC del ejecutable se consultó en `http://127.0.0.1:8766/jsonrpc`; `loadPreset` recibe nombre, banco y tipo de preset. Se verifica el nombre y que no esté modificado al arrancar.

**Altavoces integrados:** 88 grabaciones del SK-EX → Web Audio → IR REW, `normalize=false` → dinámica/techo de muestras → USB Clavinova. Se mantiene porque tiene encaminamiento verificable y evita cambiar tu configuración musical. Las muestras duran 6,5 s y provienen de una velocidad MIDI; la polifonía mantenida está acotada, con colas breves de liberación.

**Cantabile existente:** se abrió y se inspeccionó **Lite**, con Pianoteq VST3 y Convology XT, usando Yamaha Steinberg USB ASIO. Observación puntual: 64 muestras/44,1 kHz, CPU 0,8 %, memoria 337,2 MB, *time load* 18,8 %. No es un benchmark comparativo ni una medida de latencia; no se modificaron tus canciones.

Cantabile puede alojar el instrumento y el convolucionador, pero su servidor de control es exclusivo de Performer. Lite no expone esa API. No se encontró un puerto MIDI virtual instalado para enlazar de forma aislada las preguntas y la monitorización con esa cadena. Una integración futura puede usar puerto virtual y canción dedicada, Performer o un host propio; habría que comprobar aislamiento de entradas, salida seca/corregida, bypass, recuperación y latencia, no limitarse a cargar plugins.

**Equalizer APO:** se encontró una configuración existente para TOPPING/Sennheiser y micrófono de webcam. No se modificó: es ajena a la corrección de los altavoces del piano. Aplicar un filtro de endpoint indiscriminadamente podría alterar otros programas; además no se asume que intercepte ASIO.

**Capturar ASIO con loopback WASAPI:** no se adoptó. Microsoft documenta el loopback sobre la mezcla del motor de audio compartido; no es una captura genérica de cualquier controlador ASIO. También se evitó sumar una ruta seca y otra corregida, que duplicaría el sonido y añadiría desfase.

**Resultado:** sigue pendiente una ruta de Pianoteq en vivo con IR hacia el Clavinova integrada y validada. No se instaló un controlador virtual ni se compró/cambió una licencia para aparentar que se había resuelto.

Fuentes verificadas:
- [Cantabile: servidor de red, exclusivo de Performer](https://www.cantabilesoftware.com/guides/networkServer).
- [Comparación oficial de ediciones](https://www.cantabilesoftware.com/compare).
- [Guía de desarrollo de red](https://www.cantabilesoftware.com/guides/networkDeveloperGuide).
- [Microsoft: WASAPI loopback](https://learn.microsoft.com/en-us/windows/win32/coreaudio/loopback-recording).

## Ejercicios y pedagogía

Se priorizaron **imitación de intervalos** y **reproducción de tríadas**: relacionan oído y teclado y reutilizan la entrada real. El intervalo exige octava exacta; las tríadas se evalúan por conjuntos de clases de altura. Las inversiones varían el estímulo, pero no hay evaluación de bajo/inversión exacta.

Se conservó el oído funcional como inicio recomendado y la memoria de notas como práctica opcional. No se implementaron superficialmente dictado melódico, ritmo ni lectura. Estos requerirían otro modelo de respuestas, control temporal y una validación específica.

La repetición se pondera por errores y revisiones vencidas, evitando repeticiones excesivas. El espaciado es una regla de producto, no un algoritmo clínicamente validado. La ayuda se registra y no cuenta para preparación ni alarga los intervalos. La velocidad informada sigue incluyendo decisiones, movimientos y estimaciones del controlador.

La investigación de entrenamiento auditivo y de intercalado justifica probar práctica distribuida y variada; no valida por sí sola nuestros parámetros o una promesa de oído absoluto:
- [Entrenamiento de reconocimiento de intervalos](https://pmc.ncbi.nlm.nih.gov/articles/PMC6384134/).
- [Investigación sobre intercalado y retención](https://pmc.ncbi.nlm.nih.gov/articles/PMC8476370/).

Las estadísticas muestran sesiones, niveles inicial/final, acierto inicial, dificultad por elemento y confusiones. El acierto global incluye ayuda; la preparación usa solo preguntas independientes. No se comparan como equivalentes dos niveles distintos ni se afirma una mejora auditiva individual sin pruebas de transferencia.

## Fallos corregidos y regresiones

- Escrituras concurrentes, borradores offline, JSON roto y campos inválidos: almacenamiento atómico, copias conservadas, versiones y recuperación explícita.
- Ediciones externas invisibles y versiones reutilizadas al reiniciar: huella de contenido y lectura fresca en GET/PUT.
- Conflicto protegido pero sin salida práctica: exportación local seguida de carga explícita del servidor, sin fusión automática.
- Conflicto que perdía su bloqueo después de dos recargas: se conserva el indicador del borrador hasta resolverlo explícitamente; regresión con recargas repetidas.
- Inicio/introducción abandonados que podían crear una pregunta en otra sesión: tokens e identidad de sesión.
- Resumen que desaparecía o se registraba dos veces: ciclo de sesión y continuación corregidos.
- Pedal sostenido cuyo temporizador revelaba una pregunta nueva tras salir: cancelación y token del gesto.
- Pausar una confirmación y reanudar como pregunta nueva: conservación de la fase y de la puntuación.
- `Enter` sobre un botón que ejecutaba el atajo global en lugar del botón: interacción nativa respetada.
- Pantallas que reaparecían desplazadas, barras de tarjeta estiradas y resumen estrecho: desplazamiento de la pantalla real, altura fija y overlay acotado.
- Inicio visual vacío mientras se cargaba el audio: las tarjetas aparecen antes de preparar el motor; se comprueba ese orden con observación del DOM.
- Nota sostenida por perder un note-off en la cola: parar un guion no borra MIDI vivo pendiente; pánico completo sí reinicia el sonido.
- Ataques de igual altura solapados y duraciones positivas redondeadas a cero: conteo de referencias y separación mínima de 1 ms en MIDI.
- Reproducción que aparecía después de parar/cambiar de motor: generaciones y cancelación tras esperas.
- MIDI mal formado, notas repetidas, canal confundido y salida arbitraria: validación y selección conservadora.
- Pedales/muestras con referencias retenidas: limpieza y acotación; no se confunde monitorizar muestras con el modelado de Pianoteq.
- IR inválida o nombre duplicado: validación estructural y negativa explícita a sobrescribir.
- Puerto ocupado, arranques simultáneos y motor ajeno: identidad del servidor, mutex del lanzador y propiedad estricta del proceso.
- Render que podía dejar una biblioteca parcial, temporales grandes o preferencias modificadas: preparación aislada, validación antes de sustituir y copia de la biblioteca anterior.

## Evidencia de pruebas

**Automatizadas y aisladas:** 25 pruebas Node, incluyendo HTTP real con archivos temporales, recuperación tras corrupción, conflicto entre dos escritores, ediciones externas y reinicios. Semilla 825: 300 guiones de 30 notas, verificando sus finales; semilla 42: 2.000 pares de preguntas de intervalos/tríadas sobre raíces, modos e inversiones.

**Edge real, respuestas simuladas:** cuatro ejercicios, acierto/error/confirmación, resúmenes, inicios solapados, pérdida simulada de piano, pausa, pedales, cancelación, cambios rápidos de salida, IR propias, conflicto/exportación y ventana compacta. El único HTTP 409 esperado se comprueba por ruta/estado; no se ocultan otros errores de consola. Los archivos y perfiles son de pruebas.

Se corrigieron pruebas que daban evidencia equivocada: esperar la promesa de elección anterior no aseguraba que hubiera terminado un cambio de salida; se espera la transacción completa. La prueba de recuperación externa necesitaba crear realmente una copia diaria. Se verifica el desplazamiento de `.screen`, no el de `main`, que no es el contenedor desplazable.

**Pianoteq offline real:** Do4 estéreo, 48 kHz y 6,5 s en carpeta temporal; pico OGG decodificado 0,906531. Se conservó la biblioteca anterior y un render de silencio inyectado fue rechazado antes de sustituirla. No se regeneraron las 88 muestras del usuario; preferencias y manifiesto reales permanecieron idénticos.

**Hardware/software real, última medición aislada:**

| Prueba | Resultado observado |
|---|---|
| Enumeración MIDI | Clavinova detectado; no demuestra pulsaciones recibidas |
| ASIO de Pianoteq | TOPPING, 64 muestras a 44,1 kHz |
| 100 confirmaciones HTTP + JSON-RPC MIDI | Mediana 1,147 ms; p95 11,301 ms; máximo 11,525 ms |
| Cuatro notas graves/medias con IR bass boost | Pico digital Clavinova 0,7243576; TOPPING 0 durante esa prueba |
| Respaldo tras cierre del motor | Pico digital TOPPING 0,07202819; Clavinova 0 durante esa prueba |
| Cierre forzoso del proceso privado | Muestras preparadas, misma pregunta pausada, ninguna puntuación añadida |
| Reinicio | Pianoteq privado vuelve a estar disponible |
| Integridad | Preferencias originales y progreso real idénticos byte a byte; cero notas programadas al terminar |
| Lanzador cotidiano | Acceso directo abrió la ventana real de Oído; tras cerrarla, servidor con autoapagado y Pianoteq privado terminaron automáticamente |

Los picos proceden de `IAudioMeterInformation`, muestreado aproximadamente cada 10 ms; pueden omitir picos breves y no son niveles acústicos. Se mantuvo TOPPING como salida predeterminada. La confirmación de petición no mide la tecla física, el ataque audible ni los conversores. Las pequeñas diferencias entre ejecuciones anteriores y la última son variación del experimento, no una mejora acreditada.

## Límites pendientes, sin esconderlos

No se ha validado la respuesta con pulsaciones físicas del usuario, el encendido/apagado real durante una sesión, todos los gestos de pedal físicos, una escucha comparativa ni la latencia completa. Tampoco se ha hecho una sesión de varias horas, un corte eléctrico real o un benchmark exhaustivo de CPU/memoria/polifonía.

El respaldo por muestras y su salida digital sí se comprobaron; eso no demuestra que funcionen con cualquier conflicto de ASIO o dispositivo. La corrección es la IR existente, no una nueva calibración acústica ni una garantía de ausencia de saturación en cualquier combinación.

No hay mezcla automática de dos historiales en conflicto. Las transacciones del servidor están serializadas; para cambios manuales o restauraciones se recomienda cerrar la app. No se proporciona exclusión transaccional frente a un editor externo que escriba exactamente durante el renombrado.

## Protección y continuación

Hay Git local con una línea base de fase uno y una versión de esta fase. `data`, muestras, IR, logs y preferencias están excluidos. La instantánea completa inicial `oido-phase1.zip` queda en los archivos de esta sesión; no se publica ni sustituye la copia de seguridad del equipo.

Las preferencias del instrumento están en `%APPDATA%\Modartt\Pianoteq93.prefs`; las privadas de ejecución, en `%LOCALAPPDATA%\Oido\runtime`. Contienen información sensible: no imprimirlas ni incorporarlas a Git, informes o adjuntos. Las canciones de Cantabile y la configuración de Equalizer APO no se cambiaron.

Próxima mejora de mayor impacto: una canción/host aislado para Pianoteq + convolución en vivo con medición real de ida y vuelta. Después, validar retención y ergonomía con práctica humana antes de añadir dictados o lectura temporal.

La continuación y revisión de estas conclusiones está en [Fase 3](PHASE3.md) y [Fase 4](PHASE4.md). Las cifras y limitaciones anteriores corresponden a la segunda fase; no se sustituyen retroactivamente por resultados nuevos.

## Fase 6: audio de baja latencia (decisiones revisadas)

- **Filtrar en vez de rechazar MIDI.** La protección del preset rechazaba cualquier CC desconocido y tumbaba el directo con los CC19/CC88 del CLP-825. Ahora se reenvía solo lo musical y el resto se descarta y se cuenta. La protección se mantiene.
- **Host propio también para auriculares.** El motor en vivo pasa a ser el predeterminado en ambas salidas, con el controlador elegido por perfil. El standalone privado queda como alternativa. Motivo: mismo motor, MIDI nativo opcional y configuración efectiva observable.
- **Perfiles por salida y sin dispositivos fijos.** Los nombres de este equipo solo aparecen como valores por defecto de las pruebas de hardware, sustituibles por variables de entorno.
- **Latencia sin micrófono.** Por decisión del usuario, no se mide con el micrófono de la webcam y se retira una conclusión basada en él. Se informan solo cifras digitales etiquetadas; la percepción se recoge con una valoración guiada.
- **No modificar el driver Yamaha.** Su modo *Stable* fija 15,3 ms. Se recomienda el modo *Low Latency* en su panel, sin cambiarlo automáticamente.

Detalle y evidencia en [Fase 6](PHASE6.md).

## Fase 7: volumen y perfiles universales (decisiones revisadas)

- **Niveles basados en evidencia, no en suposiciones.** Un estudio offline con el Pianoteq real (12 escenarios habituales, exigentes y extremos; pico verdadero y muestras recortadas) mostró que el techo 0,25 y la ganancia ≤0,2 de los altavoces eran a la vez bajos y recortaban. Pasan a −9 dB con techo 1,0: unos 5 dB más fuertes y sin recortes en interpretaciones plausibles.
- **Sin compresor ni limitador.** Se retiró el compresor del motor de muestras. El techo solo es una red de seguridad que se cuenta y se muestra. Sin corrección, la ganancia inicial es −3 dB y no 0 dB: a 0 dB, cuatro de seis escenarios *ff* plausibles superan el fondo de escala, mientras que a −3 dB ninguno lo hace. Más volumen debe venir del amplificador analógico.
- **Ganancia en dB por perfil, tras la corrección y en caliente.** El preset no se toca y el stream no se reabre.
- **Perfiles con nombre en lugar de auriculares/altavoces.** Ninguna capacidad depende del tipo de aparato y la entrada MIDI es independiente. El cambio rápido de la cabecera solo aparece con ≥2 perfiles. La configuración del autor se migra sin pérdidas.

Detalle y evidencia en [Fase 7](PHASE7.md).

### Revisión específica de los perfiles

- **Identidad antes que afinidad.** «Detectar» borraba el dispositivo y algunas búsquedas tomaban la primera salida que compartía una palabra. Se exige nombre exacto y único y se conserva la API seleccionada. No es seguro inferir correspondencias ASIO/WASAPI a partir de una marca, ni usar la entrada MIDI como identidad de salida.
- **Una ganancia pertenece a una configuración.** Se cancela el debounce al cambiar de ruta y cada petición lleva un `configurationId` efímero. El servidor rechaza identificadores antiguos incluso si las peticiones llegan después de configurar otro perfil. Si se guarda una ganancia mientras configure está en vuelo, se reconcilia antes de habilitar la interpretación, sin reabrir audio.
- **IR y nivel no viajan a otra salida.** No se admite IR sobre el predeterminado móvil de Windows; cambiar manualmente de dispositivo/API retira la IR y atenúa a −12 dB o menos. Las muestras descartan voces/colas y permanecen silenciadas hasta tener salida, IR y nivel preparados. Si desaparece su sink explícito se silencian, no se acepta el predeterminado como sustituto.
- **Las alternativas respetan la ruta.** Muestras solo en el mismo endpoint exacto; sin coincidencia, error explícito y silencio. No se pasa automáticamente al standalone con su salida/volumen ajenos al perfil. Se cierra el standalone privado al abandonarlo, sin tocar procesos ajenos.

## Fase 8: niveles por ejercicio, lectura real, aplicación musical y presets

- **El nivel se elige en la ficha.** Cada ejercicio conserva su nivel y su evidencia; elegir otro no toca los demás ni marca como dominados los omitidos (`masteredLevels` solo se gana tocando). Se recomienda un nivel y la prueba de nivel es opcional, breve, a tempo libre y no puntúa.
- **Piezas originales generadas, no un banco fijo.** Así cada lectura es nueva de verdad (alternancia y transferencia, Abushanab y Bishara) y una por sesión vuelve otro día para medir retención (Simmons). El generador limita saltos, extensión de la mano y acordes a posiciones tocables, y las pruebas definen partituras y respuestas esperadas independientemente del generador y del corrector.
- **Alturas, ritmo y continuidad por separado.** Una alineación por programación dinámica evita que una nota omitida o añadida convierta el resto del compás en una cadena de fallos. La corrección localiza el compás/pulso y propone una acción concreta (Ji y O'Neill).
- **Estudio y tempo son contextos distintos.** El estudio prepara la pieza, pero solo la lectura continua a tempo acredita un nivel de piezas (`masteryScope`). Antes de esta corrección, ocho estudios limpios bastaban para dominar el nivel.
- **Solo ataques.** El ritmo puntúa los ataques respecto al pulso elegido. No se evalúan duraciones, liberaciones ni pedal: la liberación MIDI se mezcla con el pedal de resonancia y no se ha validado. La claqueta solo da el tempo; no se compara la entrada con su audio porque esa referencia no está calibrada.
- **Presets solo mediante el standalone.** Con el standalone, el cambio se confirma (`loadPreset` y lectura con `getInfo`), se ofrecen solo presets con licencia y se recupera el anterior si falla. El VST en vivo restaura un estado privado verificado; no se pudo confirmar otro timbre con renderizados comparables, así que sigue en Warm y no se ofrece una elección sin verificar.
- **Clon público reproducible.** Las baterías de Edge funcionan sin muestras, IR ni Pianoteq: piano sintético e IR sintéticas generadas en temporales. La memoria separa el coste inicial de la caché de notas del crecimiento sostenido.

Detalle y evidencia en [Fase 8](PHASE8.md) y [investigación](RESEARCH.md).

## Transcripción con IA externa y formatos 1–3

- **El JSON nativo es la vía principal; el reconocimiento óptico, la alternativa.** Las IAs multimodales externas transcriben con más fidelidad que el OMR local en las pruebas reales (Home, Casa Asteroide). Oído no integra ninguna API comercial: entrega un kit independiente del proveedor e importa el resultado. El OMR se conserva sin cambios funcionales.
- **Versionado explícito del formato.** Un archivo sin `format` es formato 1 y conserva exactamente su comportamiento. Formato 2 conserva también su semántica; las nuevas capacidades de opcionalidad mixta, paréntesis editoriales y cierres libres extendidos requieren `"format": 3`. Una versión desconocida se rechaza en lugar de interpretarse a medias.
- **Repeticiones: escritas por defecto en formato 1, desplegadas en formato 2.** Los archivos antiguos se practicaban tal como estaban escritos; cambiarlo alteraría progreso y secciones. En formato 2 el recorrido real (casillas, D.C., D.S., Coda, Fine) es el que se practica, y el progreso y las secciones siguen el recorrido con los números de compás impresos.
- **Mano, voz y pentagrama son conceptos distintos.** El pentagrama decide dónde se dibuja; la mano, quién toca y qué se practica en «una mano»; la voz, la plica y la polifonía. Una nota con `:lh` en el pentagrama superior se practica con la izquierda.
- **Lo escrito frente a lo interpretado.** Swing, rit./accel. con objetivo y pedal cambian la reproducción y la referencia temporal, nunca la notación. Las notas opcionales se dibujan entre paréntesis y por defecto no se exigen; el estudiante puede exigirlas. La digitación parcial no inventa dedos.
- **Un solo validador.** El validador portable del kit se genera empaquetando los módulos reales (`songs.js`, `score.js` y sus dependencias); la especificación toma sus listas del código. `test/ai-kit.test.mjs` comprueba que el validador portable y el interno dan el mismo resultado en ejemplos válidos e inválidos, que los ejemplos de la documentación fallan por el motivo que dicen y que no quedan marcadores sin rellenar.
- **Escrituras reversibles en la biblioteca.** Importar nunca sobrescribe en silencio: una actualización conserva nombre e identificador (y por tanto el progreso) y guarda la versión anterior; cada operación queda en un diario y puede deshacerse mientras el archivo no se haya modificado después. Un archivo nuevo cuyo `id` colisiona pierde el `id` en lugar de heredar el progreso ajeno.

## Formato 3: opcionalidad, ligaduras y cierres libres

- **La opcionalidad describe ataques, no duración.** En una cadena, solo se toca el primer cabezal no ligado. Si ese ataque es opcional se puede omitir toda la cadena; si es obligatorio, la obligación no cambia porque una continuación esté entre paréntesis. Las continuaciones nunca son ataques nuevos. Los reataques se orientan sin penalizar en «A mi ritmo» y se cuentan como ataques añadidos en «Con ritmo». La tecla mantenida, la liberación y CC64 se muestran separadamente; no puntúan duraciones, porque la liberación MIDI no es una medida acústica calibrada.
- **Paréntesis con semántica explícita.** `(E4)` sigue significando nota opcional; `((E4))` (formato 3) dibuja una sola pareja de paréntesis editoriales/cortesía y la nota sigue siendo obligatoria. Así, la transcripción conserva lo que se ve sin convertir una indicación editorial en una libertad de ejecución.
- **El cierre libre v3 se ancla al último ataque del compás final.** Puede seguir a otras figuras y dejar silencios escritos; ya no hay que dividir el compás. El acorde se infiere de las alturas que suenan en ese punto, incluidos tonos opcionales y notas mantenidas, y admite conjuntos de dos o más clases de altura. La inversión y duplicación son libres; se exigen las clases obligatorias de los ataques nuevos. Los formatos 1–2 conservan la regla histórica de tríada mayor/menor de compás completo.
- **Kit y retrocompatibilidad.** Formato 3 extiende los formatos 1 y 2; no se reinterpreta ningún JSON existente. El validador portable se vuelve a generar desde los mismos módulos de la aplicación y sus ejemplos prueban paréntesis editoriales, cadenas mixtas, duración de una sola emisión, repetición, transposición y cierres extendidos.

## Transporte musical y modelos largos

- **Una transformación del modelo compilado, no de las alturas de audio solamente.** `transpose.js` trabaja después del despliegue de la forma y antes del corte por sección. Conserva todas las duraciones, referencias de ataque, voces, manos, pentagramas y marcas; recalcula alturas y posiciones diatónicas, armaduras locales, cifrados, adornos y tríadas finales. La escritura sigue la función diatónica del original; una modulación que exigiría una armadura teórica se escribe en una tonalidad enarmónica convencional. Se admiten dobles bemoles y alteraciones mayores en el dibujo del modelo transportado, sin ampliar la sintaxis JSON. Los empates entre notas y entre pentagramas mantienen la misma grafía incluso al cambiar la armadura.
- **Restaurar es recuperar el modelo original, no invertir operaciones acumuladas.** Una caché por modelo/intervalo/tonalidad evita mutar el JSON y evita pérdidas por enarmonización sucesiva. No se exportan transportes: no hay un segundo serializador musical incompleto. No cambia la versión del formato ni el comportamiento de canciones sin transporte.
- **La evidencia de práctica no es intercambiable entre transportes.** Los nuevos intentos y contextos llevan intervalo y tonalidad de destino; los del original conservan exactamente sus claves anteriores. Un cambio enarmónico sin cambio sonoro tiene su propio contexto de lectura. Las notas fuera del piano se muestran sin eliminarse ni moverlas de octava y bloquean el inicio de la sección.
- **La polifonía es simultaneidad, no longitud de partitura.** El motor de muestras limitaba a 96 el total de fuentes programadas, incluyendo las futuras, y robaba sus voces en el instante actual. Un modelo largo podía perder sus primeras notas antes de que empezaran. Ahora se cuentan intervalos sonoros que se solapan y se roba la voz en el nuevo ataque. Se comprueba que todas las muestras estén disponibles antes de programar la primera nota; cualquier fallo se explica en pantalla.
- **Límites coherentes de reproducción.** La validación común admite hasta 16.384 eventos agrupados, 32.768 notas y dos horas, en vez de 512 eventos/2.048 notas/cinco minutos. El planificador nativo admite los 65.536 mensajes on/off correspondientes y un mensaje JSONL de hasta 8 MiB; su cola MIDI inmediata conserva el límite independiente de 8.192. Los guiones inválidos fallan explícitamente. Las repeticiones largas en 6/8 no requieren corregir ni simplificar el JSON original.
- **Evidencia.** `test/transpose.test.mjs` cubre todas las combinaciones de tonalidades admitidas del mismo modo y los ejemplos v1/v2, integridad de las marcas, enarmonías, modulaciones, ligaduras cruzadas, secciones, acompañamiento, rangos, contextos y audio largo. `node tools/check-song-playback.mjs <carpeta>` audita la biblioteca local completa en todas las tonalidades del mismo modo, además de ±2 semitonos por manos y recorridos, sin escribir archivos ni activar audio. Ejecutado sobre la biblioteca instalada (11-12-2026, revisión 749c2c5): 17 canciones, 561 configuraciones (manos, repeticiones escritas/desplegadas, ±2 semitonos y todas las tonalidades del mismo modo), 0 fallos, incluidas Hallelujah, Bohemian Rhapsody y One Summer's Day; los SHA-256 de los archivos no cambiaron. `test/e2e_transpose.py --library <carpeta local>` usa copias temporales y audio de Edge silenciado físicamente: verifica MIDI simulado, progreso separado, transporte/restauración, errores visibles, vista previa y señal Web Audio real al inicio del modelo, incluido el caso de 86 compases en 6/8. No demuestra una interpretación humana ni una prueba auditiva del piano físico.

## Progreso de ligaduras y pausa por foco

- **Solo la ligadura de prolongación une cabezas.** `tieChains()` sigue `tieIn`/`tieOut` por nota, también entre pentagramas; `slurs` siguen siendo arcos de fraseo y no entran en la cadena. SVG identifica cada cabeza por pentagrama, evento y nota, de modo que acordes parciales, voces y cambios de sistema conservan su propio estado.
- **Un único reloj para el modelo y la práctica a tempo.** `pieceScript(..., {trackScore:true})` entrega las ventanas escritas de cada cabeza y `tieProgressEvents()` las despliega según el recorrido audible, incluidas repeticiones, anacrusas, tempo y calderones. Cabezas futuras siguen pendientes; la actual se ilumina azul y cada una pasa a verde al terminar su duración escrita. En «A mi ritmo» no se inventa un metrónomo: las cabezas de la cadena permanecen azules mientras la tecla está pulsada y avanzan a completadas con el siguiente ataque aceptado más allá del empate.
- **Tecla y resonancia son estados diferentes.** Los note-on/off del piano describen tecla física; CC64 describe el pedal. Si se suelta la tecla con CC64 abajo, se muestra el sonido sostenido por pedal, no una tecla sostenida. Liberación y pedal son avisos visuales, nunca una calificación: Oído no mide duración MIDI ni convierte una pedalera/dispositivo en examen de ligaduras. En estudio libre un reataque de la nota que sigue ligada ofrece una indicación y no suma fallo; en «Con ritmo» el reataque es un ataque extra existente y el informe lo nombra como ligadura.
- **Pausar conserva el reloj, no reinicia la canción.** `pauseOnFocusLoss` se normaliza a true si falta (progreso antiguo), se guarda como preferencia y gobierna `blur` y `visibilitychange`. `Trainer.playback` conserva la lista original, la posición, el límite de espera y el clock; el take conserva sus ataques y desplaza sus timestamps por el tiempo pausado, que no se puntúa. En WebAudio se suspende el `AudioContext`, con muestras, envolventes y eventos futuros intactos. En el host nativo Live/ASIO/WASAPI, `Timeline.pause/resume` congela el estado VST y las colas según el reloj de muestras; procesa liberaciones/pedal de entrada mientras silencia el stream, desplaza la cola pendiente por los frames pausados y continúa sin reataque. Las pruebas de sonido del navegador y los focos repetidos no abren una salida física.
- **Límite honesto de los motores sin transporte.** Pianoteq standalone y la salida MIDI externa no ofrecen una operación fiable de pausa/seek de voz. Oído detiene y reconstruye los eventos futuros desde la posición guardada; una nota que ya sonaba debe volver a enviarse una vez al reanudar, por lo que su envolvente puede reatacar. No reproduce los ataques anteriores ni la canción completa. WebAudio y LiveEngine no tienen ese reataque.
- **Compatibilidad y evidencia.** No cambia el formato JSON ni la puntuación de duraciones. `remainingEvents()` omite ataques pasados y conserva el tiempo restante de notas activas en motores reprogramables. `test/e2e_songs.py` comprueba cabezas ligadas durante modelo, práctica libre y a tempo, CC64, reataque y dos pérdidas de foco; también guarda la opción desactivada y confirma que la reproducción continúa. `test/live-dsp.py` congela/reanuda la Timeline y el callback del VST sin reataques, salida física ni cambios de driver. La liberación/pedal no se presenta como fidelidad acústica calibrada.
- **Hardware disponible en esta ejecución.** La consulta de solo lectura al entorno Live no encuentra ningún host ni salida ASIO; hay una salida WASAPI, pero no coincide con la ruta exacta configurada para la prueba local. No se abrió una ruta distinta ni se reprodujo audio físico. La pausa ASIO/WASAPI se valida aquí con la Timeline y el callback nativos sin salida; queda pendiente la escucha/medición en una instalación con el controlador y endpoint seleccionados disponibles.
