# ¿Me ayuda ensayar el enlace sugerido?

Este protocolo es opcional. Oído no inicia un experimento, no pide un diario ni cambia de nivel a quien lo utilice. Sólo tiene sentido si quieres comparar dos maneras de estudiar y el coste de tomar notas te parece asumible. Si resta ganas o tiempo de tocar, abandónalo. No se necesitan grabaciones, micrófono, partituras adjuntas ni datos personales.

## 1. ¿Anticipa el siguiente tropiezo?

Antes de abrir la sugerencia de Oído, apunta qué entrada crees que costará y elige una de control semejante en gesto y densidad. Usa claves privadas cortas como `m4v2d-alt` para el compás 4, segunda visita, mano derecha y altura. Fija también la edición, sección, sentido de la repetición, modo, tempo, clic y acompañamiento. Un cambio de mano o velocidad implica otra pregunta.

Fija la propuesta de Oído con la información que ya existía, antes de la toma. Para cegar al alumno, otra persona puede anotarla a partir del último informe antes de que el alumno lo abra. Si ya conocías la propuesta, marca `frozen=false`. Si no alcanza el umbral (tres ocasiones fiables, dos incidencias de la misma clase en sesiones de dos fechas) anota una abstención. No elijas la predicción a posteriori.

Toca la primera toma completa sin modelo ni pistas. Registra las entradas observables en `observed`, también las correctas, y el subconjunto con incidentes comparables en `incidents`. No adivines una causa física. Excluye del denominador de aciertos lo que no se intentó o no se pudo juzgar. El informe separa acierto, fallo, abstención, ausencia de observación y dificultades fuera de la propuesta. Una incidencia fuera se cuenta una vez por clave y toma. Cuando hay abstención, todas las incidencias observables quedan fuera. La aceptación de un consejo no prueba que funcione.

## 2. ¿Resuelve mejor la entrada al día siguiente?

1. Prepara seis parejas de enlaces distintos, sin solapamiento. Ambos enlaces de cada pareja deben superar el umbral anterior. Iguala longitud, preparación, gesto, densidad y tempo. Dos parejas bastan para decidir si el procedimiento es viable. Fija cómo reconocerás una reentrada correcta y el siguiente apoyo. El éxito requiere llegar a ambos sin reiniciar.
2. Antes de estudiar, toca una toma de referencia de cada uno. Comunica el lugar en ambos casos. Reserva una frase diferente de dificultad similar por condición para explorar transferencia. Fija la pareja, el tiempo, las ayudas disponibles y las condiciones antes del sorteo.
3. Lanza una moneda una sola vez por pareja. Cara asigna la estrategia sugerida a A, cruz a B. Anota el resultado sin repetir el sorteo. Alterna qué estrategia se estudia primero. Permite el mismo tiempo activo y las mismas ayudas al estudio libre. Cuenta por separado el tiempo de ajuste y el disfrute voluntario de 1 a 5. Registra el resultado inmediato aunque sea un fallo.
4. **Medida primaria**. En la primera toma independiente del día siguiente, en otra sesión y tras 20 horas como mínimo sin exposición, ¿se resolvió la entrada hasta el apoyo siguiente? Si se oyó la obra o se volvió a practicar entre medias, marca la exposición. Excluye la pareja del contraste si un lado no cumple el protocolo o si el tiempo activo del lado largo excede al otro en más de un 10 %. Este margen es una decisión práctica previa. Un error musical con toma válida cuenta como fallo. Sin éxito autónomo previo se habla de resolución diferida. Sólo usa la palabra retención cuando existió ese éxito.
5. Secundarias. Contrasta cada frase reservada una sola vez e indica si era nueva. Para siete días, mide otra vez desde la última exposición, incluida la prueba del día siguiente. Un segundo intento del mismo día no reemplaza al primero. Anota también si olvidaste un dato o falló el sonido. Una exclusión no se transforma en empate.
6. Revisa las filas, los empates, las ausencias y si una estrategia siempre fue primera. Si la ventaja sólo aparece dentro del ensayo, simplifica y conserva la elección manual. Si predomina en la resolución diferida sin empeorar la transferencia, la carga o el disfrute, prueba el atajo en otra familia de gestos. Con empate, costes crecientes, datos escasos o señales opuestas, mantén la elección libre. El informe no aplica esta decisión.

## Registro local opcional

En un archivo JSON aparte, fuera de `data`, empieza por `{"format":"oido-study-1","predictions":[],"pairs":[]}`. Añade una fila por observación. No apuntes nombres, rutas, audio o notas MIDI. Usa claves alfanuméricas con puntos, guiones o guiones bajos de hasta 48 caracteres. Los ejemplos siguientes son **ficticios**. No los incluyas en resultados reales.

Ejemplo de fila de `predictions`. Un valor `null` en `app`, `self` o `control` indica abstención. `history.days` y `history.sessions` se refieren a los días y sesiones con incidencias del mismo tipo. Sin ese historial Oído se abstiene.

```json
{"id":"f1","frozen":true,"app":"m4v2d-alt","self":"m6v1d-alt","control":"m2v1d-alt",
 "history":{"opportunities":4,"incidents":3,"days":2,"sessions":2},
 "first":{"complete":true,"independent":true,"technical":false,
          "observed":["m2v1d-alt","m4v2d-alt","m6v1d-alt"],"incidents":["m4v2d-alt"]}}
```

Ejemplo de fila de `pairs`. `assigned` es el lado al que le tocó la estrategia propuesta. `first` indica qué lado se estudió primero. La referencia y el resultado inmediato se anotan como éxitos o fallos. `priorIndependent` certifica la existencia de un éxito independiente anterior en la misma condición. `technical=true` indica un problema técnico. `daysSince` cuenta fechas locales transcurridas desde la última exposición y `gapHours` horas reales.

```json
{"id":"p1","frozen":true,"comparable":true,"oneDraw":true,"assigned":"a","first":"b",
 "a":{"link":"a1","history":{"opportunities":4,"incidents":2,"days":2,"sessions":2},
      "baseline":false,"immediate":true,"priorIndependent":false,"activeSec":90,"setupSec":10,"enjoyment":4,
      "next":{"ok":true,"complete":true,"technical":false,"independent":true,"first":true,
              "otherSession":true,"daysSince":1,"gapHours":23,"unexposed":true}},
 "b":{"link":"b1","history":{"opportunities":4,"incidents":2,"days":2,"sessions":2},
      "baseline":false,"immediate":false,"priorIndependent":false,"activeSec":90,"setupSec":5,
      "next":{"ok":false,"complete":true,"technical":false,"independent":true,"first":true,
              "otherSession":true,"daysSince":1,"gapHours":24,"unexposed":true}}}
```

En cada lado se puede añadir `week` con la misma estructura de `next` (mínimo 168 horas y 7 fechas) y `transfer` con los campos booleanos `novel`, `independent`, `technical`, `complete` y `ok`. Un dato opcional omitido queda sin medir. Cada enlace sólo puede formar parte de una pareja. Revisa las filas incompletas sin remplazar las tomas originales.

Desde la raíz de desarrollo ejecuta `node tools/learning-report.mjs --study "C:\ruta\estudio.json"`. Este modo sólo lee el registro indicado y muestra la comparación en la terminal. No reconstruye las predicciones, el sorteo o tus decisiones desde el historial de Oído. El programa comprueba la estructura y la elegibilidad declarada. No puede verificar si los enlaces eran equivalentes o estaban bien cegados. El aprendizaje de un pasaje puede facilitar otro. Esta comparación personal no aísla todas las causas ni permite conclusiones universales.
