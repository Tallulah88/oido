# Fase 8: niveles por ejercicio, lectura real, ritmo por frases, aplicación musical y presets

Revisión de partida: `3fc2d55` (etiqueta `pre-phase8`). Toda afirmación de este informe lleva una de estas etiquetas:

- **[simulado]**: Edge real con la app real, pero las pulsaciones llegan por MIDI simulado (`oido.midi.simulate`) y el reloj de la interpretación es el de la prueba.
- **[digital]**: medido con software real sin escuchar: Pianoteq real por su API, HTTP o heap de JavaScript.
- **[hardware]**: observado con el piano físico o escuchando. **En esta fase no se ha validado nada en hardware**: al cerrarla, el Clavinova no estaba conectado (no aparece entre los dispositivos de Windows). La ruta MIDI y de audio del directo no cambió respecto a la fase 7, en la que sí se comprobó con el piano físico.

## Qué hay de nuevo

| Área | Antes (`3fc2d55`) | Ahora |
|---|---|---|
| Elegir nivel | En Ajustes, una lista de niveles separada del ejercicio | En la ficha de cada ejercicio, con el recomendado marcado. Modalidad y tempo están al lado. Prueba de nivel opcional. Cambiar uno no toca los demás ni da por dominados los omitidos. |
| Lectura | Techo: frases de tres notas naturales en una clave | Ocho niveles; del 5 al 8 son piezas originales de 4–8 compases con armaduras, alteraciones, puntillos y doble pentagrama. Estudio a tempo libre o lectura continua a tempo. |
| Corrección de lectura | Primera nota equivocada | Alturas, ritmo y continuidad por separado; cada error con compás y pulso, sin cadena de fallos, y un «Siguiente paso» concreto (practicar el compás, repetir la frase). |
| Ritmo | Un compás de 4/4 | Frases de 2–4 compases con subdivisiones, silencios, síncopas, ligaduras y semicorcheas (niveles 5–8, acumulativos). Corrección por compás y pulso: ataque omitido, añadido o desplazado y tempo. |
| Aplicación musical | — | Recorrido de 5 pasos con 4 piezas originales: oír el motivo → reconocerlo entre 3 compases → mano derecha → mano izquierda → ambas a tempo. |
| Inicio | Botón de práctica del día, sin «Retomar» | «Empezar la práctica de hoy», «Retomar» el último ejercicio y fichas con nivel, modalidad y tempo. |
| Progreso | Tablas largas por ejercicio | Resumen breve y selector por ejercicio. Las piezas comparan primer día, repaso diferido y piezas nuevas. |
| Timbre | Solo SK-EX Warm | Selector de presets de Pianoteq en Sonido, con el motor standalone. |
| Pruebas | El E2E necesitaba muestras e IR privadas | Las dos baterías de Edge funcionan en un clon limpio con recursos sintéticos. |

Las decisiones pedagógicas (umbrales, repasos, alternancia, corrección localizada) y los estudios que las respaldan están en [RESEARCH.md](RESEARCH.md).

## Recorridos y número de acciones [simulado]

`python test\e2e_pieces.py` parte de un perfil nuevo en un servidor aislado y cuenta las acciones:

- **Principiante:** primera pregunta tras **3 clics**: «Empezar la práctica de hoy» y las introducciones, sin desplazarse.
- **Lector avanzado:** pieza en doble pentagrama, a tempo, tras **4 acciones** en Inicio: elegir nivel, elegir «a tempo», Empezar y cerrar la introducción. En `3fc2d55` había que ir a Ajustes, buscar la fila de lectura, cambiar el nivel y volver a Inicio, y aun así el techo eran frases de tres notas: **no existía ese material**.
- **Volver a un nivel:** la evidencia se guarda por nivel (`|level:N`) y no se borra al cambiar. El E2E comprueba que cambiar de nivel no altera los otros ejercicios ni pierde intentos, y una prueba unitaria que los niveles omitidos nunca quedan dominados.
- **Retomar** aparece tras la primera sesión (y no en un perfil nuevo) y vuelve al último ejercicio con su nivel.

Capturas comparables (1280×900 salvo las estrechas, de 640 px):

| | |
|---|---|
| ![Inicio, perfil nuevo](img/phase8/home-fresh.png) | ![Inicio, lector avanzado](img/phase8/home-advanced.png) |
| ![Estudio a tempo libre](img/phase8/reading-study.png) | ![Lectura a tempo](img/phase8/reading-tempo.png) |
| ![Un error aislado, sin cadena](img/phase8/reading-one-error.png) | ![Ritmo: ataque omitido y acción concreta](img/phase8/rhythm-missing.png) |
| ![Aplicación: reconocer el motivo](img/phase8/apply-choices.png) | ![Aplicación: ambas manos a tempo](img/phase8/apply-both.png) |
| ![Prueba de nivel](img/phase8/placement.png) | ![Progreso, resumen](img/phase8/progress.png) |
| ![Progreso, detalle de piezas](img/phase8/progress-reading.png) | ![Pieza a 640 px](img/phase8/piece-narrow.png) |

## Corrección de la interpretación

**Casos definidos a mano [digital].** `test\score.test.mjs` y `test\piece-session.test.mjs` usan partituras escritas a mano (por ejemplo, la Oda a la alegría con sus 15 ataques y tiempos), no salidas del generador. Las respuestas esperadas también se escriben aparte del corrector. Cubren:

- latencia constante de 150 ms;
- una nota equivocada, señalada una sola vez sin arrastrar el compás;
- un ataque omitido y otro añadido, localizados sin cascada;
- una detención, contada como continuidad y no como notas tarde;
- tempo distinto, ataque desplazado y acorde arpegiado;
- ligaduras;
- accidentales de cortesía y armaduras.

**Recorrido completo [simulado]** (salida real de la última ejecución):

```text
reading tempo, clean: 100 % alturas · 100 % ritmo · 100 % continuidad
reading tempo, one wrong pitch: 92 % · 100 % · 100 %  ['compás 2, pulso 3: tocaste Si♭4; está escrito La4']
reading tempo, one omitted attack: ['compás 2, pulso 1: falta Do3-Sol3-Sol4']
reading study, one wrong key: 90 % a la primera
rhythm phrase, one omitted attack: 88 % ritmo · 100 % continuidad  ['compás 1, pulso 1 y: falta un ataque']
apply path: hear → choose (one wrong option) → right → left → both at tempo: 100 % · 100 % · 100 %
placement: {'level': 6, 'passed': [4, 5]}
MIDI loss mid-piece: paused, nothing scored, restart from the beginning; rapid level change clean
```

**Qué se mide en ritmo:** solo los ataques (note-on) respecto al pulso elegido. No se evalúan la duración, la liberación MIDI ni el pedal. Con el pedal de resonancia, la liberación de la tecla no indica cuánto suena la nota, y esa relación no se ha validado con el piano. La claqueta solo fija el tempo: la entrada no se compara con el audio de la claqueta porque esa referencia temporal no está calibrada.

**Robustez [simulado]:**

- desconexión MIDI a mitad de pieza: pausa sin puntuar y, al reanudar, vuelta al principio;
- cambio rápido de nivel con una pieza abierta;
- resumen de sesión con «Otras 6»;
- restauración del progreso y conflicto entre ventanas (en `test\e2e.py`).

## Errores encontrados y corregidos en esta fase

1. **Pausar o desconectar el MIDI durante una pieza lanzaba una excepción.** `renderSequence` no aceptaba el guion de una pieza, y la sesión quedaba sin pausar. La prueba de desconexión de `e2e_pieces.py` cubre la regresión.
2. **El estudio contaba para dominar el nivel.** Ocho lecturas limpias a tempo libre bastaban para dar por superado un nivel de lectura continua. Ahora el estudio tiene su propio contexto (`masteryScope`) y la introducción no se repite al cambiar de modalidad. Hay una prueba unitaria y otra E2E que comprueba que 8 estudios limpios no dominan el nivel.
3. **Ruido en consola en un clon limpio.** Pedir el manifiesto de muestras ausente producía un 404. El servidor responde ahora `{missing:true}` y el navegador usa el piano sintético sin error.

## Memoria [digital]

`e2e_pieces.py` toca 8 piezas seguidas y mide el heap de JavaScript tras forzar la recolección. Separa la caché de notas (coste inicial de generar o cargar sonidos) del crecimiento sostenido:

| Recursos | Heap, piezas 1→8 | Caché de notas | Crecimiento no explicado por la caché |
|---|---|---|---|
| Muestras reales (búferes fuera del heap) | 4,2 → 4,3 MB | 192,5 MB, cargada al inicio | 0,1 MB |
| Clon limpio, piano sintético | 28,9 → 31,8 MB | 23,6 → 26,2 MB, generada al tocar notas nuevas | 0,2 MB |

El sintético guarda un búfer de 4 s por nota (≈0,77 MB, como máximo 88 notas): ese crecimiento está acotado y no es una fuga. El umbral de la prueba es menos de 2 MB de crecimiento sostenido.

## Presets de Pianoteq [digital]

`node tools\preset-check.mjs` abre una instancia privada del Pianoteq standalone, con copia de preferencias en solo lectura, y comprueba:

- **Catálogo:** 888 presets en la instalación de referencia (`getListOfPresets`), 162 con licencia. Se identifican por nombre y banco; los de demostración no se ofrecen.
- **Cambio verificado:** `loadPreset` y después lectura con `getInfo`, unos 2 ms por cambio. Cambios rápidos consecutivos terminan en el último pedido.
- **Preset ausente o sin licencia:** se rechaza y se recupera el anterior, comprobado con `getInfo`.
- **Reinicio:** la elección se guarda en el progreso (`pianoteqPreset`) y se pide al activar el standalone (`activate`). El valor inicial sigue siendo **SK-EX Warm** original, y `preset-check` termina verificando la vuelta a él sin modificaciones.
- Las preferencias originales, licencias y presets del usuario no se modifican ni se imprimen.

**El directo (VST) no ofrece selector.** Restaura un estado privado verificado (hash, versión y 2.297 parámetros). El repositorio ya documentaba un cargador que aceptaba un archivo de preset sin cambiar el sonido, y no se ha podido confirmar el estado efectivo de otro timbre con renderizados comparables. Por eso sigue en Warm. En Sonido, el selector explica que actúa sobre el motor *Pianoteq como aplicación*, con la salida, el volumen y la corrección de ese perfil. No se ha escuchado el resultado **[hardware pendiente]**.

## Clon público y pruebas

En un clon sin `public\samples`, `public\ir` ni Pianoteq [digital/simulado]:

- `npm test`: 112 pruebas, todas aprobadas. Incluyen un arranque de servidor con directorio de recursos vacío: manifiesto `{missing:true}`, `.ogg` 404, traversal 404, `/api/ir` vacío, `index.html` 200 y Pianoteq «no disponible».
- `python test\e2e.py`: aprobado.
- `python test\e2e_pieces.py`: aprobado. Ambos pasan solos a `--synthetic-assets` (piano sintético e IR sintéticas de `test\fixtures.py` en una carpeta temporal; el servidor recibe `--assets-dir`, solo para pruebas).

Con los recursos privados se ejecutaron también ambas baterías: aprobadas y sin errores de consola.

**Accesibilidad [simulado]:**

- todos los controles visibles de Inicio, Ajustes y Progreso tienen nombre accesible (WCAG 4.1.2);
- el foco de teclado es visible (2.4.7);
- con 640 px de ancho (equivalente a 1280 px con zoom al 200 %), ni Inicio ni una pieza en doble pentagrama desbordan horizontalmente (1.4.10);
- el selector de motivos de la aplicación musical se maneja con Tab y Enter;
- los pedales siguen los atajos de siempre.

No se ha revisado con un lector de pantalla real.

## Comprobación de aprendizaje humano

`node tools\learning-report.mjs [progress.json]`, en solo lectura, y Progreso comparan para cada nivel y modalidad tres conjuntos: el **primer día**, el **repaso diferido** (la misma pieza ≥20 h después) y las **piezas nuevas** de dificultad equivalente en días posteriores. Protocolo sugerido:

1. Día 1: 6 piezas del nivel elegido, a tempo.
2. Día 2 o 3: una sesión normal, que incluye una pieza diferida y piezas nuevas.
3. Una semana después: otra sesión y ejecutar el informe.

Es la evolución de una persona, **no un experimento controlado**. No hay todavía datos reales: queda pendiente con el piano físico.

## Límites concretos

- No se ha tocado ninguna pieza en el Clavinova durante esta fase. La dificultad real al teclado (digitación, saltos) se ha revisado leyendo las partituras generadas y con las restricciones del generador, no tocándolas.
- Ni las duraciones ni el pedal se puntúan.
- El grabado es propio y limitado: sin ligaduras de expresión, matices ni digitación, y sin importar partituras.
- La aplicación musical tiene 4 piezas originales, material inicial ampliable.
- Los umbrales (`PIECE_RULE`, `PHRASE_RULE`, `DELAYED_GAP`) son decisiones de producto razonadas, pendientes de calibrar con uso real (ver [RESEARCH.md](RESEARCH.md)).
- El selector de presets no actúa sobre el directo VST.
