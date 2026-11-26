# Decisiones, experimentos y estado

Registro para retomar el proyecto sin perder contexto. **Verificado** significa comprobado en el equipo real; **supuesto** significa no comprobado.

## Arquitectura

- **App web local sin compilación.** Un servidor Node (`server.mjs`, sin dependencias) sirve la interfaz en `localhost:8765`, que se abre como ventana de app de Edge con un perfil dedicado (`start.ps1`, `Oido.vbs`).
  - Motivos: Web MIDI, Web Audio y `setSinkId` vienen de serie en Edge; la interfaz se itera rápido y no hay nada que instalar.
  - Se descartaron:
    - Electron o Tauri, por pesados para una herramienta personal.
    - Python con GUI, porque ofrece una interfaz peor y obliga a gestionar MIDI y audio a mano.
- **El navegador lee el piano** (Web MIDI). El servidor solo hace de puente con Pianoteq y guarda el progreso en `data/progress.json`, con copias diarias.
- **Lógica pura separada** (`theory.js`, `exercises.js`, `progress.js`) con pruebas unitarias. Cada ejercicio implementa una interfaz común: pregunta, guion de reproducción y evaluación. Así, intervalos, acordes o melodías se añadirán sin tocar el resto.

## Sonido

- **Preset:** *Shigeru Kawai SK-EX Warm*, sin cambios (petición del usuario). Además es el único instrumento con licencia (Pianoteq 9 Stage).
- **Pianoteq en vivo, no archivos de audio** (pregunta del usuario sobre acordes). Pianoteq simula las cuerdas que suenan juntas: resonancia simpática y pedal. Sumar muestras sueltas no lo reproduce, así que para acordes futuros el modo en vivo es claramente mejor.
  - Pianoteq corre en modo `--headless --serve 127.0.0.1:8766 --prefs-read-only`.
  - El servidor le envía MIDI por JSON-RPC; un acorde se envía en una sola llamada.
  - Medido: latencia de petición de mediana 1,3 ms, jitter 0,6 ms. Búfer ASIO de 64 muestras a 44,1 kHz (1,5 ms).
  - **Verificado:** Pianoteq arranca, queda listo y no modifica sus preferencias ni la licencia (hash idéntico antes y después de arrancar, tocar y cerrar).
  - **Supuesto:** que suena en los auriculares. El usuario sí lo oye, pero no lo he medido acústicamente, porque el ASIO no pasa por el medidor de Windows.
- **Respaldo:** si el ASIO está ocupado (Cantabile o un Pianoteq abierto), se usan **muestras** del mismo preset, renderizadas con Pianoteq (`tools/render_samples.py`).
- **Tercera vía:** el sonido propio del Clavinova vía MIDI out. **Verificado.**

## Salidas: auriculares frente a altavoces del piano

- **Auriculares (por defecto):** Pianoteq en vivo y sin corrección, porque la corrección es para la sala y los altavoces del piano, no para los auriculares.
- **Altavoces del piano:** muestras SK-EX enviadas con `AudioContext.setSinkId` a "Line (Clavinova)" y corregidas con un `ConvolverNode` (`normalize=false`, ganancia unidad como en Cantabile).
  - Pianoteq no tiene convolución propia y su salida ASIO es única, por eso se usan muestras en este modo.
  - Coste asumido: no hay resonancias simpáticas en los acordes por altavoz.
  - **Alternativa futura:** encaminar Pianoteq por un ASIO o cable virtual hacia un convolucionador (Cantabile, EqualizerAPO). Es más complejo y frágil, así que se pospuso.
- **Correcciones:**
  - La IR de REW del usuario: versiones *bass boost* (la del Cantabile, por defecto) y plana, mínima fase, estéreo, 44,1 kHz.
  - Se pueden añadir WAV en `data/ir/` desde la interfaz; se validan con `decodeAudioData` y deben durar 10 s o menos.
- **Verificado el 26/11/2026** con el medidor de pico de Windows (`IAudioMeterInformation`):
  - En modo altavoces, el audio llega al endpoint del Clavinova (pico 0,115 con notas medias) y nada al Topping.
  - El peor caso (acordes graves a velocidad máxima con *bass boost*) da un pico de 0,88, sin saturación gracias al compresor (−6 dB, ratio 8).
  - Al volver a auriculares se quita la corrección.
  - **No verificado acústicamente:** el piano tiene el volumen al mínimo.
- **Endpoint "Line (Clavinova)":** estaba deshabilitado en Windows. Con autorización del usuario se habilitó mediante `IPolicyConfig::SetEndpointVisibility`; se comprobó que la salida predeterminada sigue siendo el Topping.
  - Para revertirlo, se usa la misma llamada con `0`, o se deshabilita desde *Configuración → Sonido*.
- **Monitorización** (oír lo que tocas):
  - Con auriculares, el MIDI del piano se reenvía a Pianoteq, por lotes y en orden.
  - En modo altavoces está desactivada por defecto: con *Local Control* en On se oirían dos pianos.
  - No se envía CC122 (Local Control) automáticamente, porque su efecto en el CLP-825 no está verificado y cambiaría el comportamiento del piano fuera de la app.

## MIDI y permisos

- Edge exige el permiso **`midi-sysex`** incluso para notas normales. Las etiquetas de las salidas de audio requieren el permiso de micrófono; la app **nunca graba**.
- `tools/grant-permissions.mjs` siembra esos permisos en el perfil dedicado, solo con Edge cerrado, porque Edge reescribe las preferencias al salir.
- Pedales:
  - Izquierdo: repetir la nota.
  - Central: repetir la cadencia.
  - Damper (derecho): ignorado, porque se pisa por costumbre.
- El piano se apaga solo: la app vuelve a detectarlo con `statechange` y con una comprobación cada 15 s.

## Pedagogía

Investigación: oído funcional (estilo método Kodály y apps como *Functional Ear Trainer*) frente a oído absoluto (Van Hedger, Heald y Nusbaum, 2019: algunos adultos mejoran claramente con entrenamiento intensivo y progresivo).

- **Ejercicio principal: grados en una tonalidad.** Una cadencia establece el contexto; tras acertar suena la resolución a la tónica.
  - Se responde tocando, que une oído y teclado.
  - Se acepta cualquier octava.
- **Nota absoluta** como ejercicio secundario: empieza con un par de notas muy contrastadas y se amplía de forma gradual.
- **Repetición adaptativa:** se pregunta más lo que más falla.
- **Puntuación:** solo cuenta el primer intento, para que la estadística sea honesta. Tras 3 fallos se revela la nota y hay que tocarla para fijarla.
- **Dominio para subir de nivel:** ≥90 % de aciertos en una ventana de max(20, 3k) respuestas, cada elemento con al menos 2 aciertos de 3 y mediana de respuesta ≤4 s. La velocidad importa, porque el reconocimiento debe ser automático.

## Problemas encontrados

- En PowerShell 5.1, `localhost` resuelve a IPv6 y fallaba; se usa `127.0.0.1`.
- En la API síncrona de Playwright, los *route handlers* solo se ejecutan durante llamadas a Playwright, así que hay que usar `page.wait_for_timeout` y no `time.sleep`.
- La captura de la ventana de app de Edge mediante automatización de escritorio no siempre está disponible, por lo que la verificación visual se hace con Playwright.

## Pendiente o ideas

- Verificar con el usuario el ciclo completo con pulsaciones reales: hasta ahora las respuestas se han simulado; la entrada MIDI real está verificada.
- Ejercicios futuros: intervalos, calidad de acordes (aquí Pianoteq en vivo marca la diferencia), dictado melódico y lectura de partituras.
- Opcional: Pianoteq corregido por los altavoces mediante un convolucionador del sistema.
