# Fase 3: aprendizaje transferible y experimentos proporcionados

26/11/2026. Base recuperable: commit local `fb49bc8`. No se publican datos, sonidos, preferencias ni licencias. Este registro separa comportamiento comprobado del programa, hipótesis pedagógicas y medidas físicas.

## Prioridades y decisiones

Se conservan Node, Edge y Web MIDI. La alternativa VST3 con convolución superó pruebas reales y se integra para altavoces; el standalone ASIO de auriculares y las muestras permanecen recuperables. No se cambia de framework ni se construye un modelo matemático del cerebro. El esfuerzo se concentra en aprender frases, distinguir retención de fluidez inmediata, aislar contextos de evaluación y someter persistencia/audio a fallos relevantes.

### Investigación aplicada, no promesas

- [Carter y Grahn, 2016](https://pmc.ncbi.nlm.nih.gov/articles/PMC4989027/): diez clarinetistas avanzados, práctica bloqueada de 12 minutos o alternada cada tres minutos, evaluación al día siguiente. Resultados favorables al intercalado cuando hubo diferencias, pero variables según el evaluador. El propio artículo describe resultados nulos o diferentes en otros grupos/instrumentos. Justifica explorar bloques variados, no garantizar que exactamente seis preguntas o tres bloques sean óptimos para este usuario.
- [Schorn y Knowlton, 2021](https://pmc.ncbi.nlm.nih.gov/articles/PMC8476370/): retención y transferencia de secuencias motoras implícitas al día siguiente. No es un ensayo de entrenamiento auditivo ni de interpretación de piano; se usa como evidencia complementaria, no como validación directa.
- [Telesco y colaboradores, 2021](https://symposium.music.org/index.php?option=com_content&view=article&id=7863): estudio exploratorio de recuperación de melodías pianísticas. La literatura de recuperación motiva separar estudio y comprobación, pero no valida nuestros umbrales ni una ventaja garantizada en música. El resumen original fue accesible; no se atribuye a una revisión limitada una demostración exhaustiva.
- Se contrastó el enfoque funcional de resolución y modalidades de dictado/imitación de EarMaster. Algunas páginas oficiales devolvieron 403/404; no se copiaron ejercicios ni se dio por revisada una aplicación que no se utilizó. Se aprovecha el piano como respuesta motora, evitando depender de botones de opción.

**Producto:** tres bloques breves recomendados y reversibles, sin cambios de tarea en cada nota. La preparación inmediata permite ampliar material en sesiones individuales; el repaso diario no promueve niveles. La intervención humana de semanas/meses sigue siendo necesaria para comprobar utilidad real.

## Aprendizaje nuevo

- Memoria de melodías: frases originales generadas, 3–5 notas diatónicas, raíces y distancias variables, direcciones ascendentes/descendentes/cambiantes y notas repetidas. Se espera a que termine la frase; la respuesta se recoge en orden, sin aciertos parciales que den pistas. Se informa la primera posición equivocada y se repite la frase completa. Ritmo libre: no se atribuye una evaluación rítmica a esta modalidad.
- Tríadas: opción de evaluar el bajo real de la inversión. No depende del orden de llegada MIDI ni de una octava arbitraria. El modo anterior por clases de altura se conserva por defecto.
- Comprobación en otra tonalidad: pequeña sesión independiente, sin cambiar el ajuste habitual ni ascender por esos resultados.
- Práctica recomendada: prioridad a elementos conocidos vencidos, una dificultad reciente y variedad melódica. Los repasos no introducen ítems nuevos. Se puede salir, repetir o elegir cualquier ejercicio; no se fuerza una supuesta inteligencia infalible.
- Consejos conservadores: con suficientes respuestas y acierto bajo se propone reducir dificultad/volver otro día; no se diagnostica un problema auditivo cuando podría ser motor o de memoria.

## Fallos pedagógicos encontrados

1. Las respuestas asistidas no acreditaban preparación, pero sí mejoraban el historial usado para seleccionar preguntas y mostrar barras. Ahora el historial independiente está separado.
2. La preparación de intervalos ascendentes podía pasar a armónicos; una tonalidad fija podía acreditar otra y una melodía corta una larga. La preparación filtra el contexto exacto de práctica.
3. Tres observaciones con dos aciertos podían ocultar un ítem muy débil. Se exige ≥80 % por ítem y se amplía la ventana de conjuntos grandes a `max(20, 5k)`, con ≥90 % global. Son reglas de producto, no intervalos de confianza ni umbrales clínicos.
4. El selector no prestaba suficiente atención a cobertura reciente en conjuntos grandes. Se añade presión hacia ítems poco observados, conservando variedad y prioridad a errores; un alumno perfecto de trece ítems puede progresar en la simulación.
5. Espaciar fechas no demuestra retención. La comprobación diferida requiere una respuesta independiente, una variante ya reconocida y ≥20 h desde la exposición registrada anterior. Introducciones, repeticiones y preguntas abandonadas impiden fingir un intervalo limpio.
6. Un cambio de raíz/variante se registra por separado, no como retención. «Variante nueva» no demuestra transferencia a repertorio real.

Formato 3 conserva niveles, totales, confusiones y sesiones anteriores. No inventa ayuda/contexto ausentes del historial antiguo. Los nuevos ensayos registran fecha, contexto, variante, nivel, ayuda, origen y posición del error; retención y variantes se informan por recuento y días, no por una etiqueta de dominio definitivo.

## Validación adversarial

- Perfil perfecto, respuestas al azar, perfección asistida y debilidad escondida: 600 preguntas por perfil con semilla reproducible. Solo el perfecto obtiene preparación. No simulan la adquisición humana ni prueban eficacia.
- Cobertura de trece ítems: 800 interacciones reproducibles; no hay triples consecutivos y el perfil correcto logra cobertura.
- 1.200 frases: alturas/longitudes/orden, errores de octava, repeticiones y diversidad; más de 50 patrones y todas las raíces.
- 30.000 eventos MIDI y 10.000 respuestas: estado y registros acotados, normalización idempotente y simulaciones excluidas del diagnóstico físico.
- Cuatro cierres abruptos del escritor: queda un documento completo anterior o nuevo; no equivale a cortar físicamente la alimentación.
- Fallo de renombrado inyectado: archivo reconocido y token intactos; temporal propio limpiado.
- Siete mutaciones deliberadas en copias temporales: ayuda, contexto, retención prematura, borrador en vuelo, conflicto offline, versión futura y octava melódica. Las regresiones detectaron las siete. No es cobertura exhaustiva ni una puntuación de calidad.
- 500 casos reproducibles de metadatos malformados: reparación idempotente, porcentajes independientes posibles y conjunto de introducciones sin duplicados.

### Defectos de fiabilidad corregidos

- Cerrar la página durante PUT podía marcar el caché como limpio antes de recibir confirmación. El borrador permanece pendiente durante la petición en vuelo.
- Recargar offline una copia en conflicto perdía su bloqueo aunque la ruta online lo conservase; si el token coincidia con el servidor, un reintento podía sobrescribirlo. Se mantiene el indicador también en recuperación offline.
- Una versión futura del progreso podía normalizarse destruyendo modalidades desconocidas. Ahora se rechaza sin renombrar ni sobrescribir el documento.
- Una ráfaga MIDI retenida por una solicitud lenta podía exceder el límite de la API y perder note-offs. Se drena en mensajes completos de hasta 4095 bytes; una saturación extrema detiene el sonido explícitamente.
- URLs malformadas y peticiones con Host ajeno: rechazo controlado. Se comprueban origen y solicitudes entre sitios, y se añade CSP sin scripts externos, `eval` ni enmarcado. No se presenta como autenticación frente a procesos locales.
- Entrada durante reescucha/corrección melódica, respuestas parciales tras pausa y repetición de resúmenes: bloqueos/cancelaciones y regresiones en Edge.
- Un teclado virtual que usaba `play()` por tecla sustituía el guion y no permitía un acorde real. Ahora transmite ataques/liberaciones independientes en canal 15; no borra las notas del ejercicio.
- Dos ataques MIDI vivos de igual nota/canal seguidos de una liberación dejaban una referencia y ninguna orden de note-off. Se reprodujo el fallo y se corrigió: un reataque sigue siendo una sola tecla pulsada, mientras los guiones solapados conservan sus conteos. La regresión cubre mensajes y estado; el VST real confirma también la amortiguación sonora.
- El selector mostraba «salida automática no encontrada» cuando el host nativo sí había abierto el Clavinova pero faltaban etiquetas Web Audio. Ahora usa el dispositivo efectivo del host, sin solicitar micrófono para esa ruta.
- Respuestas JSONL nulas, de tipo incorrecto o tardías durante un cierre podían romper el servidor o reactivar el host. Se rechazan y se invalidan las preparaciones canceladas; las solicitudes y colas quedan acotadas.

### Pruebas que también estaban equivocadas

Una resta entre timestamps de coma flotante exigía igualdad exacta de 4000 ms; se tolera menos de una millonésima de milisegundo, sin relajar la exigencia musical. La prueba de Host usaba `fetch`, que no enviaba el encabezado falsificado en este entorno: se sustituyó por HTTP nativo. Los sondeos E2E basados en cadenas dependían de `eval`; se pasaron a funciones sin debilitar la CSP.

## Sonido en vivo y medidas

### Decisión reconsiderada: ya no son solo muestras

**Ruta integrada:** Edge/Web MIDI → Node/JSONL → Pianoteq 9.3 VST3 → IR seleccionada → `Line (Clavinova)`, WASAPI compartido a 44,1 kHz y bloques de 128 muestras. El cambio a auriculares cierra ese árbol y devuelve el standalone privado a TOPPING ASIO de 64 muestras, seco. No hay controlador MIDI/audio virtual ni nueva licencia. No se modificaron Cantabile, Equalizer APO ni el endpoint predeterminado de Windows.

Una investigación independiente y acotada aportó el host y la comparación de rutas. La integración, los fallos/lifecycle y la validación de Edge fueron trabajo posterior del agente coordinador; no se atribuyen al usuario las pruebas automatizadas. Se conserva el detalle reproducible y las fuentes en [`tools/live-README.md`](../tools/live-README.md).

**Warm completo, no nombre aparente:** un pequeño `.vstpreset` exportado era aceptado por el wrapper sin cambiar realmente el instrumento. Se descartó. Una referencia standalone propia, sin MIDI ni salida de audio, verifica 215 parámetros del Warm original. Se capturó después un estado nativo completo de **32.516 bytes** y **2.297 parámetros**. Tras alterar una instancia propia y restaurar otra, todos los parámetros y el nombre coincidieron exactamente; una tercera instancia restauró el estado desde disco.

El snapshot y sus metadatos permanecen privados en `%LOCALAPPDATA%\Oido\runtime\live-warm`, con hash, versión y ACL restringida. El host no depende del default actual del usuario si ese snapshot es válido. Un snapshot dañado/incompatible falla explícitamente; no se sustituye por otro preset. El bootstrap sin snapshot todavía necesita Warm como default disponible y no cambia el del usuario automáticamente. No se presenta esta comparación como API de licencia ni como igualdad binaria de todo estado interno posible.

**Protección con coste explícito:** el supervisor mantiene abiertas las preferencias originales en lectura, denegando escritura/borrado durante el directo. No cambia sus valores, atributos ni ACL. Puede impedir que otra instancia musical guarde preferencias: seleccionar muestras/auriculares antes de abrirla o cerrar Oído y esperar su autoapagado. El arranque rechaza Pianoteq/Cantabile ya abiertos; no los adopta ni los termina. Las dependencias Python están fijadas y aisladas, pero no ofrecen garantías de tiempo real duro; Pedalboard prepara el VST en modo offline aunque sus bloques se consuman en vivo.

### Corrección fiel y opciones reversibles

Se usa toda la IR REW bass boost: **131.072 frames estéreo**, unos 2,97 s. El convolucionador normaliza internamente; una calibración de impulso completo compensa su escala por canal (aproximadamente 6,743548). Error máximo observado **2,52e-8**, con posición temporal conservada. No se recorta, remuestrea ni sustituye silenciosamente el filtro.

La integración permite IR propia fuera del árbol público, la corrección plana o `Ninguna`. El host solo admite IR finita a 44,1 kHz; un formato incompatible conduce explícitamente a las muestras. La ganancia externa predeterminada es 0,12, rango 0–0,2; el ensayo de rendimiento usó **0,08**. Techo de muestras 0,25, sin garantía de pico verdadero ni nivel acústico seguro. Monitorizar el piano por altavoces sigue siendo opcional y requiere Local Control Off para evitar doblar su instrumento interno.

### Medida real de la ruta integrada, 120 segundos

Sin pruebas sonoras concurrentes, con progreso/puertos temporales y sin tocar físicamente el piano:

| Magnitud | Resultado |
|---|---|
| Pico de endpoint USB Clavinova | 0,0676947758 |
| Pico TOPPING durante esa ruta | 0 |
| Después de pánico | Ambos 0 |
| Callback: mediana / p95, últimos 2.048 callbacks | 0,6565 / 0,760965 ms |
| Máximo de callback desde configuración | 1,589 ms |
| Underruns notificados / excesos de presupuesto / muestras limitadas | 0 / 0 / 0 |
| Cociente reloj de muestras / tiempo real | 1,0000908 |
| CPU del worker, porcentaje de un núcleo | 31,55 % |
| Memoria privada comprometida, cuatro observaciones | Aproximadamente 1,01 GiB |
| Memoria residente, cuatro observaciones | Aproximadamente 355–356 MiB |
| Regreso a auriculares | TOPPING ASIO, Warm original, 64 muestras |
| Preferencias originales y progreso real durante el ensayo aislado | Idénticos byte a byte |

La memoria se observó a los 30/60/90/120 s sin crecimiento monotónico; **no demuestra ausencia de fugas durante horas**. Memoria comprometida no equivale a RAM residente. Mediana/p95 son de una ventana móvil acotada; el máximo y los contadores de fallos son acumulativos. Esa ventana evita que consultar el diagnóstico haga un trabajo creciente.

Una ejecución anterior de 30 s registró **un exceso de presupuesto y cero underruns notificados**. No se borra ese resultado ni se promete audio infalible porque la última ejecución no lo reprodujese. La latencia de salida declarada por PortAudio fue 21,995 ms; 128 frames duran 2,902 ms. Ninguno de esos valores mide tecla–ataque acústico.

Los picos proceden de `IAudioMeterInformation`, muestreado cada ~10 ms: pueden omitir picos breves, acreditan señal digital en el endpoint compartido y no sonido del altavoz. ASIO/exclusivo devolvían cero en ese medidor; no se interpretó como silencio ni como verificación física. Durante una comprobación desapareció temporalmente el endpoint Clavinova y volvió: sin acción física confirmada, no se atribuye a un apagado/encendido automático.

### Cancelación, expresión y cierre

Veinte cancelaciones preservaron la tecla viva. Se probaron bypass e IR propia, pánico, retorno a TOPPING y protección de archivos. La forma de onda del VST, no solo un contador, confirma separación entre nota viva y guion de igual altura: RMS tardío **0,007312** de referencia, **0,007903** tras liberar el guion y **0,00009163** al liberar ambas. Dos reataques vivos y una liberación producen **0,00007799**, amortiguado frente a la nota sostenida; no queda una tecla atrapada por el conteo.

Las 88 teclas produjeron señal; velocidades 35/105 y sustain/sostenuto/pedal izquierdo dieron resultados distintos en render real del plugin. Esto acredita comportamiento digital, no tacto ni escucha humana.

El acceso directo cotidiano abrió la aplicación real y su host. Al cerrar su ventana, se verificó el autoapagado del servidor y todos los procesos descendientes propios, incluidos supervisor/worker. Durante ese cierre, progreso y preferencias permanecieron idénticos. El uso cotidiano actualizó normalmente el formato antiguo con backup; no se confunde esa migración con integridad byte a byte de los ensayos aislados.

### Comparación de alternativas y límites

Se ejercitaron seis rutas breves, incluyendo Clavinova compartido, exclusivo nativo y Yamaha ASIO, y TOPPING compartido/ASIO. Se elige compartido 128 porque proporciona reloj correcto, salida de endpoint comprobable y convivencia con Windows sin alterar la ruta seca consolidada. No se declara menor latencia ni superioridad perceptiva respecto a ASIO.

Exclusivo con bloque fijo 128 parecía rápido y no notificaba underruns, pero generaba solo ~0,58 segundos de audio por segundo real: **descartado**. Exclusivo nativo mantuvo el reloj, pero solicitar 3 ms siguió dando bloques de 441 frames y salida declarada 12,698 ms; falta comprobación física independiente. No se fuerza una sofisticación que los flags por sí solos no validan.

Cantabile Performer/controladores virtuales/APO global se aplazan: la integración propia resuelve ya el flujo necesario sin comprar licencia, mezclar rutas ni alterar otros programas. Un host nativo C++ sigue siendo una alternativa si las medidas físicas muestran que latencia/fiabilidad justifican el coste; no se construye solo para prometer tiempo real que aquí no puede demostrarse.

## Reproducción y recuperación

La última batería pasó **45 regresiones Node**, **11 comprobaciones DSP**, siete mutaciones y el E2E completo de Edge, incluidos melodías, práctica diaria, exportación/conflicto, teclado virtual, dispositivo nativo sin etiquetas Web Audio y caída del directo. El contrato UI del host se simula en ese E2E; la salida real se acredita por los experimentos VST/USB separados, no por una captura de la interfaz.

El soak de Web Audio realizó 8.000 eventos MIDI simulados, 4.000 notas reales de su grafo y 40 guardados/cancelaciones. Delta observado del heap JS: **104.325 bytes**, cero voces/teclas/eventos pendientes y ningún mensaje MIDI físico atribuido a esa simulación. Es estrés acelerado, no uso humano prolongado ni medida de todo el navegador.

Los comandos están en README y `tools/live-README.md`; no se instalan dependencias durante el inicio diario. Los informes no sensibles quedan en `test\out`, fuera de Git; estados, preferencias y licencia no se adjuntan.

El commit `fb49bc8` y el snapshot de fase uno siguen conservados. **Para probar código antiguo, usar copia/worktree y datos separados.** Conservar el progreso formato 3 y el perfil actual; no abrirlos con una versión antigua que pueda desconocer modalidades/campos nuevos. Restaurar una copia compatible en el directorio aislado, nunca sobre el avance actual.

## Prueba física sencilla preparada

1. Con Oído en Inicio, tocar y soltar tres notas, incluida una repetida; accionar y soltar cada pedal.
2. Abrir Ajustes → Ver diagnóstico. Comprobar puertos, pares note-on/off y CC64/66/67 en los últimos mensajes reales. Las simulaciones no incrementan estos contadores.
3. Iniciar una melodía, esperar a que termine y reproducirla; repetir con pedal izquierdo, pausar y reanudar, desconectar y volver a conectar.
4. Para comparar acústicamente, escuchar ambas salidas por separado. Si se desea latencia tecla–sonido, usar una captura sincronizada del evento de tecla/MIDI y del ataque acústico con un dispositivo adecuado. El micrófono con el piano silenciado y auriculares no puede acreditar esa medida.

No se ha ejecutado este protocolo con las manos del usuario. Tampoco se ha acreditado una escucha perceptiva, un corte eléctrico, una sesión humana de varias horas ni transferencia a obras tras semanas de práctica. Una confirmación RPC, un tiempo de callback, el tamaño del búfer y un pico digital son magnitudes diferentes de la latencia audible.

## Líneas aplazadas

- Ritmo y lectura a tiempo real: útiles, pero necesitan evaluación temporal/calibración y otro tipo de respuesta. Se prioriza una frase bien evaluada antes que varios ejercicios superficiales.
- Modelo bayesiano/ML del alumno: pocos datos longitudinales, hipótesis no verificables. Se recoge evidencia útil para decisiones posteriores.
- Rediseño completo y nuevo framework: no resuelven una fricción de igual importancia; se conservan controles y se añade una entrada diaria clara.
- Prueba acústica automatizada artificialmente compleja: no se sustituye equipamiento/acción física con estimaciones engañosas.
- Simulación sofisticada del olvido: se usan oráculos sencillos para detectar fallos del algoritmo, no para demostrar neurociencia.
