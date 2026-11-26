# Fase 7 — Volumen, margen dinámico y perfiles de salida universales

## 1. Volumen: qué se midió y cómo

**Pregunta.** ¿Eran demasiado prudentes los límites anteriores? En la salida corregida por altavoces la ganancia era lineal, de 0 a 0,2 (−14 dB) y empezaba en 0,12 (−18,4 dB). Además, un techo de 0,25 (−12 dBFS) recortaba la señal sin avisar.

**Método.** `tools/live-levels.py` carga el **Pianoteq 9.3.0 real** (VST3, preset *Shigeru Kawai SK-EX Warm* original y sin cambios) y lo renderiza **offline, sin abrir ningún dispositivo de audio**. Así nada suena fuerte por altavoces ni auriculares. El script se ejecuta bajo `live-guard.py`, que comprueba que las preferencias de Pianoteq no cambian.

Cada escenario se mide en tres puntos de la cadena: el instrumento solo, tras la IR `clp825.wav` y tras la IR `clp825-bass-boost.wav`. En cada punto se calcula:

- el pico de muestra;
- el **pico verdadero** (sobremuestreo ×4, según BS.1770);
- la sonoridad (LUFS integrados y máximo a corto plazo);
- las **muestras que superarían 1,0** a 0, −3, −6 y −9 dB de ganancia, junto con la racha más larga.

Para repetir la medida:

```powershell
tools\live-env\Scripts\python.exe tools\live-levels.py --json test\out\level-study.json
```

Los 12 escenarios, con velocidades, voicings y pedal realistas, se agrupan en tres categorías:

| Categoría | Escenarios |
|---|---|
| Habitual | melodía *mf* con acompañamiento y pedal · escalas en octavas *f* · coral *mf* con pedal · respuestas de ejercicio *f* en todo el registro |
| Exigente pero plausible | acordes *ff* de 8 notas con pedal · octavas *ff* rápidas · graves *ff* con pedal mantenido · arpegios amplios *f–ff* · acordes de 10 notas a 127 repetidos · nota aislada a 127 en cada registro |
| Extremo artificial | racimos de antebrazo (24 teclas) a 127 · las 88 teclas a 127 con pedal |

### Resultados: pico verdadero máximo (dBTP) a ganancia 0 dB

| Categoría | Instrumento | Tras `clp825` | Tras `bass-boost` |
|---|---|---|---|
| Habitual | −5,4 | −5,9 | −3,0 |
| Exigente | +1,3 | +2,8 | +7,6 |
| Extremo | +3,1 | +3,6 | +9,9 |

### Muestras realmente recortadas por el techo de 1,0

| Situación | 0 dB | −3 dB | −6 dB | −9 dB |
|---|---|---|---|---|
| Instrumento, habitual | 0 | 0 | 0 | 0 |
| Instrumento, exigente (4 de 6 escenarios recortan a 0 dB; peor caso: 10 notas a 127) | 3.323 (rachas ≤ 0,32 ms) | 0 | 0 | 0 |
| `bass-boost`, habitual | 0 | 0 | 0 | 0 |
| `bass-boost`, exigente (peor caso) | 56.468 (≤ 4,3 ms) | 10.436 | 183 | **0** |
| `bass-boost`, extremo (racimos) | 5.042 | 3.083 | 1.102 | 53 (≤ 0,34 ms) |

### Conclusiones

1. **El instrumento solo ya llega a 0 dBFS.** Pianoteq calibra el SK-EX para que un *ff* de 8–10 notas roce el fondo de escala. A 0 dB, un uso habitual deja más de 5 dB de margen. A 0 dB recortan **cuatro de los seis escenarios exigentes pero plausibles**: acordes *ff* de 8 notas a ~115 (98 muestras), octavas *ff* rápidas (301), graves *ff* con pedal (2) y acordes de 10 notas a 127 (3.323, rachas ≤ 0,32 ms). A −3 dB no se recorta ninguno y el pico verdadero máximo queda en −1,7 dBTP; solo el caso artificial de las 88 teclas a 127 roza el techo (1 muestra). **No existe margen digital para subir el volumen por auriculares**: más volumen debe salir del amplificador o del DAC, que es analógico y no recorta.
2. **El IR con realce de graves suma unos 6 dB** en los picos exigentes. Por eso la salida corregida necesita atenuación, y con **−9 dB** no se recorta ninguna muestra en ningún escenario habitual o exigente.
3. **El volumen anterior de los altavoces era excesivamente prudente y además recortaba.** Con 0,2 (−14 dB) y el techo en −12 dBFS, los *ff* exigentes se recortaban hasta unos 5,6 dB, y aun así el nivel era bajo. Con el nuevo valor de **−9 dB y techo en 1,0**, la salida suena **unos 5 dB más fuerte que el antiguo máximo** (y 9,4 dB más que el antiguo inicial) **sin recortes** en interpretaciones plausibles.
4. **Los casos extremos no condicionan el valor predeterminado.** El techo de 1,0 queda solo como red de seguridad: protege del desbordamiento, no altera la dinámica normal y **cuenta** las muestras que recorta (`ceilingClippedSamples`). Ese recuento se muestra en el diagnóstico con una recomendación.

### Qué se cambió

- La ganancia se expresa **en dB por perfil**, entre −40 y +12 dB en pasos de 0,5. Se aplica **después de la corrección acústica** con una rampa de un bloque. Ni el preset ni sus parámetros se tocan.
- Cambiar la ganancia en caliente (`POST /api/live/gain`) **no reabre el stream**, así que no hay cortes ni se pierde la latencia lograda.
- El techo pasó de 0,25 a 1,0, y se informa del pico de salida y de las muestras recortadas.
- En el motor de muestras del navegador se **eliminó el compresor** (umbral −6 dB, ratio 8), que alteraba la dinámica. En su lugar hay una curva de saturación suave que es identidad por debajo de −3 dBFS y que solo actúa cerca del fondo de escala. La ganancia del motor de muestras usa los mismos dB que el directo, con lo que se corrigió una incoherencia: antes, las muestras por los altavoces sonaban unos 10 dB más fuertes que el directo.
- La configuración del autor se migró así:
  - Auriculares: de la ganancia lineal 1 (0 dB, el antiguo máximo) a **−3 dB**. Una ganancia que el usuario hubiera bajado se conserva.
  - Altavoces del piano: de su ganancia lineal a **−9 dB**. La migración (`LEGACY_CAP_DB`) aplica −9 dB como valor mínimo a la salida corregida antigua.
- Un perfil nuevo empieza a −12 dB, porque nada indica qué hay detrás de un dispositivo desconocido.

**Sin corrección, el valor predeterminado es −3 dB, no 0 dB.** Una primera versión de esta fase mantenía 0 dB para no bajar el volumen, pero los datos lo desaconsejan: a 0 dB se recorta la señal en interpretaciones *ff* plausibles, no solo en casos artificiales, y eso contradice el criterio de no comprometer la calidad. −3 dB es el valor más alto de la rejilla medida sin ningún recorte plausible. Supone 3 dB menos de nivel digital, que se recuperan sin pérdida subiendo el amplificador o DAC analógico. Por encima de 0 dB no hay margen digital en ningún caso.

Si el recuento sube durante el uso real, el diagnóstico propone bajar la ganancia unos dB.

## 2. Perfiles de salida universales

La distinción fija entre «Auriculares» y «Altavoces del piano» procedía del equipo del autor y condicionaba el comportamiento: solo los altavoces admitían IR, el standalone solo estaba disponible en el PC, y había rutas `speakers`/`headphones` en el host. Se sustituyó por **perfiles con nombre**, en el esquema de datos v5.

- Un perfil define el **motor** (Pianoteq en vivo, aplicación, muestras o el sonido del instrumento MIDI), la **API** (ASIO o WASAPI compartido/exclusivo), el **dispositivo**, el **búfer**, la **frecuencia**, la **corrección**, la **ganancia en dB** y la **monitorización**. Ninguna opción depende del tipo de aparato.
- Se pueden crear, duplicar, renombrar y eliminar hasta 8 perfiles. Al eliminar el perfil activo se activa el contiguo. Al eliminar una IR, desaparece de todos los perfiles que la usaban.
- La **entrada MIDI es independiente** de la salida.
- El **selector rápido de la cabecera** solo aparece con dos perfiles o más. Para quien alterna entre auriculares y altavoces aporta un cambio inmediato; con un único perfil no añade ruido a la interfaz.
- El host recibe un `label` descriptivo en lugar de una ruta semántica, y la IR es simplemente opcional.
- **Detectar** elige la API y el dispositivo de menor latencia estable para el perfil seleccionado.

**Migración.** Se ensayó en modo solo lectura sobre el `data/progress.json` real:

- `pc` pasó a «Auriculares»: directo ASIO, DAC USB, búfer 64, −3 dB.
- `piano` pasó a «Altavoces del piano»: directo WASAPI exclusivo, `ir/clp825-bass-boost.wav`, −9 dB.
- El perfil activo se conservó, no quedan claves antiguas y los historiales de ejercicios son idénticos.

## 3. Verificación

| Prueba | Tipo | Resultado |
|---|---|---|
| `node --test` (67 casos: modelo, migración, endpoint de ganancia con valores inválidos, configuración) | automática | correcta |
| `python test\e2e.py` (crear, renombrar, duplicar y borrar perfiles; ganancia en caliente sin reconfigurar; IR por perfil; cambio rápido; fallos y alternativa; conflicto entre pestañas) | navegador real, motor simulado | correcta |
| `tools\live-env\Scripts\python.exe test\live-dsp.py` (rampa de ganancia, techo, recuento de recortes) | DSP real, sin salida | 13/13 |
| Estudio de niveles (`live-levels.py`) | Pianoteq real, offline | arriba |
| Host real en silencio: ASIO con DAC USB, búfer 64; cambio de ganancia de 1 a 0,5 en caliente; reaplicar el mismo perfil no reabre el proceso | dispositivo real, sin notas | latencia declarada 3,49 ms (igual que en la fase 6), 0 underruns, preferencias de Pianoteq intactas |

**Pendiente de comprobación física o perceptiva** (no se reprodujo nada fuerte, por decisión de seguridad):

- Escuchar por los altavoces del piano a −9 dB y confirmar que el volumen es suficiente y que no hay aspereza en los *ff*.
- Tocar *ff* con auriculares a −3 dB (subiendo 3 dB el amplificador si hace falta) y revisar en **Ver diagnóstico** la línea «Nivel» (pico y muestras recortadas).
- `test\hardware.py` y `test\live-integration.py` están actualizados al nuevo modelo y compilan, pero no se ejecutaron porque emiten sonido real.

## 4. Revisión específica posterior: perfiles y transiciones

Se confirmaron estos fallos del flujo anterior y se añadieron regresiones:

| Caso | Causa comprobada | Corrección |
|---|---|---|
| Detectar podía cambiar de aparato | El botón borraba API/dispositivo antes de buscar | Se conserva la selección; solo se prueba ese endpoint y API. Sin selección se usa el WASAPI predeterminado, no se infiere ASIO por marca |
| Nombres similares podían confundirse | Se aceptaba la primera coincidencia por una palabra; se descartaban números de modelo | Audio exige nombre exacto y único. Las pistas MIDI no deciden salidas. Las salidas del navegador se ofrecen también sin host nativo |
| Ganancia atrasada sobre otro perfil | Debounce de 60 ms sin identidad de destino y petición HTTP sin versión de configuración | Se cancela el temporizador al cambiar y el servidor exige el `configurationId` vigente. También se reconcilia una ganancia guardada mientras configure estaba en vuelo |
| Diagnóstico atrasado restauraba un stream anterior | Un GET de estado podía terminar después de configure/close | La respuesta atrasada no sustituye un estado más reciente |
| IR o cola anterior sobre otra salida | El sink se cambiaba antes de retirar la convolución y el nivel anterior | Transición de muestras silenciada, voces/colas desconectadas, IR anterior retirada y nivel inicial exacto antes de habilitar sonido. Si el navegador pierde el sink explícito se silencia |
| IR cargada mientras cambiaba la salida | La carga asíncrona solo conservaba el id del perfil | Se verifica también su API/dispositivo antes de asignarla. Si cambió, el archivo queda disponible, pero no se aplica automáticamente |
| Alternativa con salida/volumen ajenos al perfil | Un fallo podía llevar al predeterminado de Windows o al standalone | Muestras solo en el mismo endpoint WASAPI exacto; sin correspondencia, aviso y silencio. Standalone/MIDI requieren selección explícita; se libera el standalone privado al abandonarlo |

Una IR requiere dispositivo explícito: no puede seguir al predeterminado móvil de Windows. Cambiar manualmente de dispositivo/API retira su IR y reduce la ganancia a −12 dB o menos; **cambiar entre perfiles guardados no modifica sus ajustes**. El cambio rápido ya no toca un acorde por sí solo: la comprobación sonora es explícita.

### Validación de esta revisión

- **73 pruebas Node**, incluidas detección, nombres ambiguos, colas/IR, ganancias caducadas y respuestas de estado atrasadas.
- **Edge real con salida silenciada**: perfiles, cuatro motores, cambios rápidos, ganancia pendiente al cambiar de perfil, ganancia guardada durante configure, carga de IR interrumpida por cambio de dispositivo, recuperación y errores sin encaminamiento alternativo inseguro. Los drivers/puertos se simulan; no constituye prueba física.
- **13 pruebas DSP nativas**, sin cambiar el callback, el instrumento, la convolución, el techo ni la rampa de un bloque del host.
- **ASIO real, sin notas ni entradas MIDI abiertas**: búfer 64, latencia de salida declarada **3,492 ms**, **0 underruns**, **0 excesos del presupuesto de procesamiento**. Ganancia en caliente sin cambiar el proceso, rechazo de peticiones antiguas/sin identificador y detección limitada al endpoint elegido. Pico instrumental/salida 0 y motor silenciado durante toda la prueba; cierre correcto.

No se usó micrófono ni captura acústica. No se repitió una escucha o interpretación humana; las cifras del driver no son latencia extremo a extremo. Se conservan las ganancias y el margen del estudio anterior.
