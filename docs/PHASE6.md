# Fase 6 · Audio de baja latencia, salidas configurables y compatibilidad universal

Objetivo: tocar con Oído con la menor latencia real posible, sin perder el SK-EX Warm original
ni la corrección acústica de los altavoces del piano, y sin depender de los dispositivos de este equipo.

Leyenda de evidencia: **[unidad]** prueba aislada · **[e2e]** Edge real con protocolo simulado ·
**[runtime]** servidor y host reales con dispositivos reales · **[pendiente]** requiere el piano encendido
o la percepción del usuario.

## 1. Causa raíz de «Directo no disponible (Only musical pedals and panic CCs…)»

Hipótesis del usuario: los CC19 y CC88 que envía el CLP-825 tumbaban el motor. **Confirmada.**

- `tools/live-core.py::midi_bytes` rechazaba con excepción cualquier CC que no fuera un pedal o un CC de pánico.
  La protección existía para que nada alterara el preset (volumen CC7, program change, etc.).
- Un único mensaje rechazado convertía todo el lote en un error: `/api/live/midi` → 500. El navegador lo
  trataba como caída del motor y pasaba a muestras. Como el piano envía CC88/CC19 con cada nota, el
  directo caía en cuanto se tocaba.
- CC88 (*high-resolution velocity prefix*) es musical: precede al note-on con los 7 bits bajos de la
  velocidad. CC19 es un controlador del fabricante sin efecto en Pianoteq.

**Corrección.** Hay una sola política compartida, en `public/js/midi-events.js` (JS) y `tools/live-core.py` (Python):

- Se **reenvían** las notas, los pedales 64/66/67, CC88 y los CC de pánico 120/123.
- Se **descartan en silencio y se cuentan**: el resto de los CC, program change, aftertouch, pitch bend,
  SysEx y los mensajes de sistema.
- Un lote nunca falla por un mensaje irrelevante.
- La protección del preset sigue intacta: CC7, program change y similares no llegan al motor.
- Los contadores aparecen en `/api/live/status` (`dropped`) y en «Ver diagnóstico».

[runtime] Se repitieron 50 veces un flujo con CC88, CC19, program change, CC7 y pedal, con ASIO Topping
a 64 muestras. Las 50 peticiones respondieron 200; el estado se mantuvo `ready` y no hubo underruns.
`dropped = {cc19:50, program:50, cc7:50}`, y CC88 pasó como mensaje musical.
[unidad] `test/audio-config.test.mjs`, `test/live-dsp.py` y `test/live-host.test.mjs`.

Otras causas de caída revisadas y corregidas:

- **Recuperación automática.** Tras un fallo se reintenta a los 2, 5, 10 y luego cada 30 s, nunca a
  mitad de una pregunta: el cambio espera a la siguiente pregunta o a reanudar. Pulsar el indicador de
  sonido fuerza un reintento inmediato. Cualquier petición fallida al host sigue contando como caída;
  esta política es deliberadamente conservadora para no sonar con un estado dudoso.
- **Doble entrada MIDI.** Ahora tiene un descarte explícito (`nativeDuplicate`): si el host lee el
  piano de forma nativa, las notas que llegan por HTTP no se suman.

## 2. Arquitectura de audio

Ahora cada salida (`pc` y `piano`) tiene **su propio perfil**, guardado en `settings.audio[salida]` del progreso:

| Campo | Valores |
|---|---|
| Motor | `live` (VST3 propio), `standalone` (solo PC) o `samples` |
| API | `asio` o `wasapi` |
| Dispositivo | Nombre exacto, sin nombres fijos en la lógica |
| Búfer | 0 (automático), 32, 64, 128, 256 o 512 |
| Frecuencia | 44,1 o 48 kHz |
| WASAPI exclusivo | Sí o no |
| Corrección acústica | IR por salida |
| Volumen | Ganancia |

Al migrar se conservan la corrección y la ganancia anteriores de los altavoces; la de auriculares queda en *ninguna*.

- **Motor en vivo por defecto en ambas salidas.** El host (`tools/live-host.py` vía `lib/live-host.mjs`)
  abre directamente el controlador elegido, sin cadena intermedia. Puede leer el piano con rtmidi
  nativo en el propio host: así se evitan el salto Edge → HTTP → Node → JSONL en la monitorización.
  Las notas del guion siguen llegando por la API.
- **Detectar.** Prueba en silencio (ganancia 0) cada controlador plausible y elige el de menor
  latencia sin underruns. Los candidatos son los ASIO y WASAPI cuyo nombre coincide con la salida
  predeterminada (PC) o con el instrumento MIDI (piano). Se excluyen los envoltorios genéricos como ASIO4ALL.
- **Sin dispositivos especiales.** Con «Muestras» o sin Pianoteq la aplicación funciona igual que antes.
  Las pruebas de hardware leen los nombres desde variables de entorno (`OIDO_TEST_SPEAKERS_ASIO`,
  `OIDO_TEST_SPEAKERS_WASAPI`, `OIDO_TEST_HEADPHONES_ASIO`, `OIDO_TEST_HEADPHONES_WASAPI`,
  `OIDO_TEST_SPEAKERS_METER`). Los valores por defecto corresponden a este equipo.
- **Configuración solicitada y efectiva.** «Ver diagnóstico» muestra las dos:
  - `sound.requestedProfile`: lo que se pidió;
  - `sound.effective`: API, dispositivo, búfer, frecuencia, latencia declarada por el driver, IR,
    underruns y tiempos de callback.
- **Modo de baja latencia (estricto).** Si el directo falla, no se monitoriza con un motor más lento.
  El indicador se pone en rojo y explica el motivo, en lugar de degradar sin avisar.
- El preset sigue siendo el estado privado Warm verificado; las preferencias originales de Pianoteq no se tocan.

## 3. Mediciones (cadena digital)

Por indicación del usuario, **no se usa el micrófono de la webcam para medir latencia**: es ruidoso y
poco fiable. Se retira la conclusión previa de que «la captura WASAPI float32 producía basura»: no
quedó demostrada.

Todas las cifras son **digitales**: latencia de salida declarada por el driver más tiempos medidos del
host. No incluyen USB-MIDI, la conversión D/A ni el retardo por el aire.

| Salida | Configuración | Latencia de salida declarada | Notas |
|---|---|---|---|
| Topping DX1 | ASIO, búfer 32 o 64 | **3,5 ms** | [runtime] 0 underruns. Elegida por «Detectar» |
| Topping DX1 | WASAPI compartido | ≈22 ms | [runtime] Comparación de «Detectar» |
| Clavinova | Yamaha Steinberg USB ASIO | 15,3 ms | [runtime, fase anterior] Fija en modo *Stable* del driver |
| Clavinova | WASAPI exclusivo, Line (Clavinova) | 12,7 ms | [runtime, fase anterior] |
| Clavinova | WASAPI compartido | ≈22 ms | |

- **Tiempos del callback con ASIO a 64:** mediana 0,25 ms, p95 0,35 ms, carga de CPU del callback 0,21 y 0 underruns.
- **Antes:** en la configuración del usuario, el directo hacia los altavoces caía a muestras en cuanto
  se tocaba (apartado 1). Las muestras se reproducen en el navegador, cuya latencia de salida estimada
  era de 70 ms (`browserLatencyEstimateMs`), sin contar la entrada Web MIDI.

**Recomendación para los altavoces del piano.** En el panel del Yamaha Steinberg USB Driver
(`ysusb_cp.exe`), cambia el modo de latencia de *Stable* a *Low Latency* y luego pulsa «Detectar».
Oído no cambia por su cuenta la configuración del driver.

## 4. Comprobación perceptiva guiada (sin micrófono)

En **Ajustes → Diagnóstico → Comprobar piano, pedales y sonido**, después de «Enviar nota suave»,
toca escalas rápidas y repeticiones y elige *Inmediato*, *Ligero retraso* o *Retraso molesto*.

- Oído guarda las últimas 10 valoraciones con la salida, el motor y la mediana digital MIDI→DAC si existe.
- Muestra esa cifra indicando qué no incluye y da un consejo según el motor y el resultado.
- Las valoraciones aparecen en «Ver diagnóstico» para afinar futuras decisiones con experiencia real.

## 5. Pruebas

- `npm test`: 65/65, incluidas la política MIDI, la migración de perfiles, los candidatos de driver,
  el emparejamiento de puertos y la normalización de las valoraciones.
- `test/live-dsp.py`: 12/12.
- `python test/e2e.py`: OK. Incluye el contrato de la interfaz del directo (protocolo simulado),
  el modo estricto, la valoración de latencia y que el diagnóstico sea JSON válido. Al probar esto se
  corrigió un defecto: el diagnóstico y la comprobación de audio mostraban el código fuente de una
  función (`sound.label`) en lugar del nombre del motor.
- `test/hardware.py`: OK con el servidor cotidiano. Se actualizó para las introducciones de la fase 5
  y para el supervisor que reinicia Pianoteq en ≈1 s. El medidor de endpoint de Windows no ve la
  salida ASIO, así que se registra como `unmeteredDriver`.
- `test/live-integration.py --allow-missing-piano --seconds 10`: OK con el piano apagado.
  Preferencias y progreso quedaron intactos.

## 6. Pendiente de validar con el piano encendido o con tu percepción

- Yamaha ASIO y WASAPI exclusivo hacia Line (Clavinova) con el nuevo host, y «Detectar» con el piano encendido.
- Monitorización con MIDI nativo desde el CLP-825: sin notas duplicadas, sin notas colgadas y con los pedales reales.
- La IR en los altavoces del piano tras los cambios de perfil.
- `test/live-protocol.py` y `test/live-hardware.py`, que necesitan el piano encendido.
- **La latencia acústica real y la sensación al tocar:** usa la comprobación guiada del apartado 4.
  Los números de este documento no la sustituyen.
