# Fase 9 — Revisión crítica de la fase 8

Partida: `214a70c` (fase 8). Alcance elegido de forma autónoma: en lugar de añadir capacidades nuevas, revisar con ojo crítico lo recién entregado (código, partituras generadas y pruebas) y corregir lo que fallaba de verdad a quien practica. Motivo: la fase 8 introdujo mucho código nuevo (piezas a dos manos, lectura a tempo, práctica por compás, prueba de nivel) con poca exposición real; el registro de uso (`data/server.log`, `data/progress.json`) solo contiene 3 sesiones previas a ella.

## Qué se encontró y cómo se corrigió

| # | Defecto (reproducido) | Efecto para quien practica | Corrección | Regresión |
|---|---|---|---|---|
| 1 | `barExtract` renumeraba posiciones pero no las referencias cruzadas (`perf.refs`, `event.perf`) | «Practicar compás N» con N > 1 fallaba al nombrar las notas escritas y no marcaba aciertos/errores en la partitura; una ligadura que salía del extracto rompía el grabado | Remapeo completo de índices; la ligadura que sale del extracto se corta | `piece-session.test.mjs` (2 casos) y `e2e_pieces.py` ahora toca el compás 2 con un ataque omitido y comprueba informe y marcas |
| 2 | El temporizador de silencio cerraba la toma al contar ataques, y una tecla de más inflaba la cuenta | Tras una blanca, la toma se cerraba antes de la nota final y la contaba como omitida | `silenceWait`: tras parecer completa, nunca cierra antes del siguiente ataque escrito pendiente según la posición estimada | `silenceWait` en `piece-session.test.mjs` |
| 3 | Un acorde arpegiado completado tarde se daba por correcto aunque incluyera una tecla equivocada | Error de altura no señalado | Correcto solo si no falta ni sobra nada; si no, `partial`/`wrong` | `score.test.mjs` |
| 4 | Una tecla de más justo antes de la barra se localizaba en «pulso 5» de un compás de 4 | Localización imposible | Se redondea la posición absoluta a medio pulso antes de calcular compás y pulso | `score.test.mjs` |
| 5 | La prueba de nivel sin ninguna pieza superada recomendaba igualmente el primer nivel de piezas | Saltarse la progresión sin evidencia | `placementRecommendation`: sin aciertos, el mínimo entre la recomendación de la progresión y el primer nivel de piezas | `piece-session.test.mjs` |
| 6 | Ventana fija de 90 ms para agrupar acordes | Semicorcheas rápidas alternadas (≈94 ms a 160 ppm) se fundían en acordes | Ventana adaptativa: 0,45 × intervalo escrito más corto al tempo máximo admitido, entre 40 y 90 ms | `score.test.mjs` (con irregularidad humana simulada) |
| 7 | Clave de sol de los niveles 5–7 anclada en la tónica de la octava 4 | En Si♭ la mano derecha subía hasta Do6 con varias líneas adicionales; en Do bajaba a Sol3 | `centredRange` desplaza el ámbito por grados para centrarlo en el pentagrama manteniendo una tónica dentro | `pieces.test.mjs` (200 semillas por nivel) |
| 8 | `npm test` intermitente: el servidor destruía el socket al rechazar una petición demasiado grande | En el uso real, un guardado sobredimensionado podía verse como «fallo de red» en lugar de un rechazo explicado | `readBody` lee y descarta el exceso hasta 8× el límite antes de responder 413 | Con 9 ejecuciones concurrentes de `npm test` fallaban 3; tras el cambio, 0 de 12 |
| 9 | `tools/mutation-check.mjs` ya no se ejecutaba en `214a70c` (dos objetivos obsoletos) | La red de mutaciones no protegía nada | Objetivos actualizados y 6 mutaciones nuevas, una por corrección | 20/20 mutaciones detectadas |

Los defectos 1–6 salieron de una revisión de código del diff `3fc2d55..214a70c`; cada uno se comprobó en el código, tiene una prueba de regresión y una mutación que la reintroduce y es detectada. El 7 salió de revisar a ojo la galería de partituras y medirlo después.

### Líneas adicionales en la clave de sol (300 semillas por nivel, todas las tonalidades del nivel)

| Nivel | Antes: notas con línea adicional | Después |
|---|---|---|
| 5 | 11,5 % | 0 % |
| 6 | 6,3 % | 0 % |
| 7 (dos manos) | 10,4 % (hasta Do6, 2 líneas) | 5,7 % (como máximo 1) |

El Do central del nivel 4 se mantiene a propósito (es el punto de referencia que se enseña). Con 1000 semillas no hubo fallos de generación; las manos se solapan en 4 de 1000 piezas del nivel 7. Se revisó visualmente el grabado de piezas del nivel 7 en Si♭, Do y Re.

## Cómo se comprobó

- `npm test`: 120/120, también en 12 ejecuciones concurrentes.
- `node tools\mutation-check.mjs`: 20/20 detectadas.
- `python test\e2e.py` y `python test\e2e_pieces.py` en Edge real con MIDI simulado: sin errores de consola; la práctica del compás 2 informa «compás 2, pulso 3: falta …» y colorea la partitura.

## Qué no se ha comprobado

- Nada de esta fase se ha probado con el piano físico ni con oído humano: los cambios de puntuación (acordes arpegiados, ventana de acorde, cierre de toma) se validaron con MIDI simulado e irregularidad sintética.
- La recuperación tras el apagado automático del Clavinova aparece en el registro (`Chosen output missing` cada 30 s, como está diseñado) pero no se observó en directo que el sonido vuelva al encenderlo de nuevo.
- La ventana adaptativa de acordes supone que un acorde humano cabe en 40 ms al tempo más rápido; acordes muy arpegiados a tempo rápido pueden dividirse (la fusión de restos de acorde los recupera, pero no se ha medido con personas).
