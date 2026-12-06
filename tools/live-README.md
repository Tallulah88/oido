# Pianoteq en vivo + IR: experimento e integración

26/11/2026. **Integrado en Oído y comprobado digitalmente; no validación acústica.**
La investigación inicial se limitó a herramientas/pruebas `live-*`. Posteriormente
el coordinador integró `lib\live-host.mjs`, servidor e interfaz, y verificó
Node → VST → IR → USB durante 120 s. Auriculares conservan el standalone privado
TOPPING ASIO; las muestras siguen disponibles. Cantabile, Equalizer APO y
preferencias originales no se modificaron. Resultados finales y límites:
[`docs/PHASE3.md`](../docs/PHASE3.md).

## Qué se verificó realmente

- Pianoteq **9 Stage / 9.3.0**, VST3 real, no muestras: 88 teclas sonoras,
  acordes simultáneos, velocidades 35/105 distintas, sustain, sostenuto y pedal
  izquierdo mediante MIDI del plugin. No hubo pulsaciones físicas ni escucha.
- **Warm original, no solo una etiqueta:** se inicia una referencia propia
  headless con `--preset "Shigeru Kawai SK-EX Warm" --prefs-read-only
  --no-audio-prefs`; se verifica `getInfo.modified=false` y el nombre exacto.
  Sus **215 parámetros** de `getParameters` coinciden con los parámetros nativos
  del VST: diferencia normalizada máxima **0,0**. El estado VST contiene el
  nombre completo Warm y no `EQ_Test`. La referencia no recibe comandos MIDI y
  se cierra antes de abrir la salida del host.
  La revisión offline posterior usa `prepare-pianoteq.ps1` con una copia privada
  temporal: `listen-all=0`, listas MIDI vacías y configuración de audio vacía.
  `--no-audio-prefs` y `getAudioDeviceInfo` confirman estado `stopped`, nombre de
  salida y búfer vacíos. Un backend seleccionado `ASIO` no significa dispositivo
  abierto. La copia privada se elimina al cerrar la referencia.
- **Restricción revisada:** existe ahora un snapshot completo privado verificado
  entre instancias. El host lo restaura antes de comprobar Warm y **no exige que
  el default del usuario sea Warm**. Si falta el snapshot, conserva el gate
  anterior; si está dañado o corresponde a otra versión, falla explícitamente.
  No se sustituye por un timbre inferior. La comparación cubre los 215 parámetros expuestos por
  esa API; no pretende demostrar igualdad binaria de todo el estado interno ni
  sustituir una API de licencia. Las 88 teclas sonoras aportan evidencia
  funcional adicional sobre la instalación licenciada.
- Preferencias `%APPDATA%\Modartt\Pianoteq93.prefs`: apertura compartida de solo
  lectura que deniega escritura y borrado durante el experimento, sin cambiar
  atributos/ACL. Huellas en RAM antes/después; contenido idéntico. Las copias
  auxiliares y el nuevo estado opaco se limitan al runtime privado. Nunca
  imprimirlos, publicarlos ni incorporarlos a Git; pueden contener licencias.
- IR real `public\ir\clp825-bass-boost.wav`: estéreo, **131.072 muestras a
  44.100 Hz**, aproximadamente 2,97 s; pico de impulso en la muestra cero.
  Convolución 100 % húmeda solo en altavoces, sin recortar ni remuestrear la IR.
- `pedalboard.Convolution` normaliza internamente. Se mide el impulso completo
  y se restaura su escala por canal, aproximadamente **6,743548**. El impulso
  resultante reproduce la IR original: error absoluto máximo **2,52e-8**,
  incluida su posición temporal. También se comprueba el resultado por bloques
  de 128 muestras. No se acepta una corrección aproximada si esa comprobación falla.

## Evidencia de salida y rendimiento

La medición final de la exploración inicial comenzó a las **14:55:47 +01:00**,
después de que el agente coordinador confirmara el cierre de su suite Edge y
ausencia de nuevas pruebas sonoras.
No se usan los picos anteriores potencialmente contaminados para atribuir salida.

Cada ruta se ejercitó unos **20 s**, con nueve notas simultáneas a velocidad 72,
936 eventos de guion, una nota viva y sustain 0/64/127. Un único `OutputStream`
estuvo abierto en cada momento. Ganancia externa 0,08; techo de muestras 0,25 (valores de entonces; desde la fase 7 la ganancia va en dB por perfil y el techo es 1,0, ver `docs/PHASE7.md`).

| Ruta | Frames de callback observados | Latencia de salida que declara PortAudio | Callback mediana / p95 / máximo | CPU del proceso, % de un núcleo |
| --- | ---: | ---: | ---: | ---: |
| Clavinova WASAPI compartido + IR | 128 | 21,995 ms | 0,604 / 0,810 / 2,014 ms | 29,94 |
| Yamaha Steinberg USB ASIO + IR | 64 | 15,283 ms | 0,462 / 0,608 / 1,083 ms | 42,18 |
| Clavinova WASAPI exclusivo, bloque nativo + IR | 441 | 12,698 ms | 2,094 / 2,743 / 3,726 ms | 29,58 |
| Exclusivo nativo solicitando 3 ms + IR | 441 | 12,698 ms | 2,071 / 2,729 / 3,601 ms | 28,79 |
| TOPPING ASIO seco | 64 | 3,492 ms | 0,244 / 0,366 / 0,804 ms | 27,75 |
| TOPPING WASAPI compartido seco, comprobación independiente | 128 | 21,995 ms | 0,398 / 0,605 / 1,057 ms | 23,49 |

En la ejecución final: **cero underruns notificados por PortAudio**, cero
callbacks que excedieran su duración de bloque, cero muestras limitadas y cero
errores del callback. Cociente de reloj de muestras frente a tiempo transcurrido:
0,9976–1,0012. No basta con mirar los flags: también se mide el ritmo de audio.

El tiempo medido llega hasta copiar el audio de salida: incluye instrumento,
filtro y comandos aplicados, pero no el registro estadístico posterior.
`portAudioCpuLoad` observa el callback completo. En Clavinova
compartido, medianas separadas: instrumento **0,377 ms**, convolución **0,208 ms**.
En Yamaha ASIO: **0,226 ms** y **0,214 ms**. El porcentaje CPU suma tiempo de
los hilos del proceso respecto al tiempo real; **no** es el porcentaje de CPU de
toda la máquina. No es directamente comparable con el antiguo 0,8 % de Cantabile.
`portAudioCpuLoad` se conserva aparte en el JSON.

Picos de `IAudioMeterInformation`, muestreo aproximado cada 10 ms:

- Clavinova compartido corregido: **0,06687169**, TOPPING **0**.
- TOPPING compartido seco: **0,0137092676**, Clavinova **0**.
- Después de pánico: ambos endpoints **0**. Windows mantuvo TOPPING como
  predeterminado; se conservó el identificador antes/después.
- **ASIO y WASAPI exclusivo devolvieron cero en el medidor de software.**
  No se interpreta como silencio ni como confirmación física: Microsoft indica
  que ese medidor se elude en exclusivo si no existe medidor hardware. En esas
  rutas se verificaron apertura, callbacks, datos no nulos y ritmo de muestras;
  falta una observación independiente de su salida física.

64 muestras a 44,1 kHz duran **1,451 ms por callback**, no de extremo a extremo.
128 duran 2,902 ms; 441 duran 10 ms. Solicitar 3 ms no consiguió reducir ese
último bloque. Las latencias declaradas por el driver tampoco son medidas de
tecla física, conversores, altavoz ni sonido audible.

## Intentos descartados y correcciones del experimento

1. `load_plugin()` sobre el directorio VST3 falló por escaneo. El binario real
   sí carga:
   `C:\Program Files\Common Files\VST3\Pianoteq 9.vst3\Contents\x86_64-win\Pianoteq 9.vst3`.
2. El CLI exportó 819 presets builtin bajo una carpeta propia; retornó 10.
   Warm tenía 557 bytes, su chunk Comp 461, frente a 24.301 del estado expandido.
   `load_preset()` aceptaba el archivo, pero **Warm → Player no cambiaba el
   nombre ni los parámetros**. Tampoco funcionaron una envoltura de estado nativo
   ni dar oportunidad al bucle de eventos mediante otra instancia aislada.
   **No se conserva ese cargador ni se declara exitoso.** Primero se verificó
   el default; después se sustituyó esa dependencia por el estado completo privado
   verificado entre instancias, descrito abajo. Los exports se eliminaron.
3. No se usa `plugin.parameters` ni la asignación genérica de atributos para
   inspeccionar el instrumento: la capa Python puede sondear rangos escribiendo
   temporalmente parámetros. Se leen exclusivamente objetos nativos `_parameters`;
   la restauración del estado verificado en RAM utiliza el descriptor nativo.
4. WASAPI exclusivo con callback fijo 128 parecía rápido y no notificaba
   underruns, pero produjo solo aproximadamente **0,58 segundos de audio por
   segundo real**. Se descartó y esa configuración ahora se rechaza. Bloque
   nativo `0`, precalentado fuera del callback, sí mantuvo el reloj.
5. El selector inicial omitía el nombre Yamaha ASIO; se corrigió. Comprobar
   otro ASIO antes de cerrar el anterior también fallaba. Ahora se cierra primero
   el stream propio; una prueba dedicada confirma **Yamaha ASIO → TOPPING ASIO**.

## Host reutilizable y protocolo

Python 3.12.10; entorno existente `tools\live-env`:
`pedalboard 0.9.26`, `sounddevice 0.5.6`, `soundfile 0.14.0`, `numpy 2.5.5`,
`python-rtmidi 1.5.8` (entrada MIDI nativa; sin él, el MIDI se reenvía por el
navegador con algo más de latencia y el diagnóstico lo indica. En Windows, el
navegador y el host pudieron abrir a la vez el puerto `Clavinova-1`; las notas
que llegan por las dos vías no se duplican).
PortAudio V19.7.0-devel. La instalación aislada se realizó después del fallo
`ModuleNotFoundError: pedalboard`; versiones en `tools\live-requirements.txt`.
No se instaló MIDI virtual, controlador de audio, integración Cantabile ni licencia.

### Revisión offline: estado completo entre instancias

`tools\live-state-probe.py` comprobó **32.516 bytes de `raw_state` completo**,
no el `.vstpreset` builtin pequeño que falló:

1. Referencia original independiente con preferencias privadas, MIDI desactivado
   y ningún dispositivo de audio reportado; comparación de 215 parámetros.
2. Captura en RAM de estado y los **2.297 parámetros nativos**.
3. Cambio temporal nativo de `Dynamics` en una instancia propia: el gate detecta
   la modificación. El descriptor `type(plugin).raw_state.__set__` y `reset()`
   restauran nombre Warm y los 2.297 parámetros: diferencia máxima **0,0**.
4. Otra instancia propia, también alterada: misma restauración exacta de
   parámetros/nombre; acorde offline finito y no silencioso.
5. Persistencia privada, lectura y comprobación SHA-256. Una tercera instancia
   arranca con `Dynamics` alterado por el probe; `factory_plugin()` recupera Warm
   desde disco sin lanzar la referencia ni depender de ese estado inicial.

No se abrió `sounddevice`, ningún `OutputStream` ni se hizo una medición de
endpoint: el agente coordinador estaba preparando un soak de muestras. No se cambió el
preset global ni se modificó `Host.configure`.

Snapshot: `%LOCALAPPDATA%\Oido\runtime\live-warm\warm-state-<uuid>.bin`.
Metadatos: `warm-snapshot.json` en la misma carpeta, con hash, versión, 215
parámetros de referencia y los 2.297 nativos. El hash y los valores completos
permanecen privados; los informes solo contienen comprobaciones y recuentos.
Las carpetas propias de estado/referencia restringen sus ACL a usuario ejecutor,
SYSTEM y administradores; no se altera la ACL del runtime padre ni del original.
La publicación de metadatos es atómica y valida el payload antes de cargarlo.
Corrupción, versión incompatible o parámetros no restaurados provocan rechazo,
sin fallback silencioso al default. La prueba corrompe únicamente datos ficticios
en una carpeta propia de `test\out`, nunca el snapshot real.

`ready.instrument.factoryPrivateSnapshot=true`,
`requiresOriginalWarmNativeDefault=false` y `factoryStateSha256Verified=true`
identifican esta ruta. Para recrearlo, ejecutar el probe con el default Warm
original disponible para el bootstrap; nunca editar manualmente el estado.
Este ensayo restaura estados alterados por parámetros, no cambia las
preferencias del usuario a otro instrumento para simular un nuevo default.
Las medidas físicas anteriores siguen siendo históricas; no se repitieron
salidas físicas para esta revisión.

```powershell
Set-Location C:\Copilot\oido
tools\live-env\Scripts\python.exe -u tools\live-host.py
```

Stdin/stdout son JSONL. Esperar `event:"ready"`; aún no existe stream de salida.
Cada petición admite `id`; respuesta `{id,ok,result}` o `{id,ok:false,error}`.
No se registra estado/licencia del plugin. Ejemplos:

```json
{"id":1,"op":"configure","label":"Altavoces","api":"wasapi","exclusive":true,"block":0,"irPath":"C:/ruta/sala.wav","gain":0.355,"measurementWindow":2048}
{"id":2,"op":"midi","messages":[[144,60,72],[144,64,72],[144,67,72]]}
{"id":3,"op":"midi","bytes":[176,64,127]}
{"id":4,"op":"play","events":[{"atMs":0,"bytes":[145,48,72]},{"atMs":1000,"bytes":[129,48,64]}]}
{"id":5,"op":"stop"}
{"id":6,"op":"panic"}
{"id":7,"op":"configure","label":"Auriculares","api":"asio","block":64,"irPath":"","gain":1.0}
{"id":10,"op":"gain","gain":0.5}
{"id":8,"op":"status"}
{"id":9,"op":"quit"}
```

- `configure`: abre una sola salida. `label` es solo descriptivo (≤40
  caracteres); no hay rutas fijas «auriculares/altavoces». `irPath` es una ruta
  WAV finita a 44,1 kHz, o `""` (u omitido) para salida seca. La API HTTP confina
  esas rutas a las carpetas de IR propias/builtin; no acepta un archivo
  arbitrario del equipo. `gain` lineal finita 0–4 (+12 dB), aplicada tras la IR;
  el servidor la envía como `10^(gainDb/20)` del perfil (si se omite, 0,08 por
  prudencia). `ceiling` (0,05–1, por defecto 1,0) es solo una red de seguridad:
  las muestras recortadas se cuentan en `ceilingClippedSamples` y el pico en
  `lastOutputSamplePeak`.
- `gain`: cambia la ganancia en caliente con una rampa de un bloque, sin
  reabrir el stream. La API HTTP `/api/live/gain` recibe `{gainDb, configurationId}`:
  el identificador de configure/status vincula la petición al stream/perfil vigente;
  si falta, caducó o se cerró, devuelve `{applied:false}` sin alterar otro perfil.
  El JSONL interno conserva `{op:"gain", gain}`. APIs `wasapi`/`asio`, nombres exactos de dispositivos;
  no fallback a Windows predeterminado. Bloques 0/64/128/256/512; 0 solicita
  tamaño nativo, **no significa cero latencia**. `exclusive:true` requiere 0.
  `latencyMs` es solo una petición al driver, no una garantía. `measurementWindow`
  admite 256–65.536 callbacks; producción usa 2.048. Mediana/p95 son móviles;
  máximo desde configuración y contadores de fallo siguen siendo acumulativos.
- `midi`: un mensaje o lote atómico de hasta 128 mensajes. Notas, presión,
  pitch bend, CC64/66/67/120/123; se rechazan program changes, SysEx y controles
  de preset/volumen. No se abre entrada MIDI nativa.
- `play`: hasta 8.192 eventos de notas, cada uno con `atMs` hasta 300.000 y
  `bytes` de un mensaje. Note-on/off equilibrados. Validación fuera del callback;
  programación posterior en reloj de muestras. Reemplaza solo el guion anterior.
- `stop`: cancela guion y libera sus notas, preservando teclas/pedal vivos.
  Los conteos de guion impiden que un note-off programado corte una tecla viva.
  Un reataque vivo de la misma nota/canal sigue siendo una sola tecla pulsada,
  para que una única liberación no deje una referencia/voz atascada.
- `panic`: cancela ambos orígenes, libera pedales/voces, centra pitch bend,
  borra presión y cola del filtro; salida silenciada hasta nuevo MIDI/guion.
- `status`: motor/ruta, frames reales, tiempos, CPU, flags, underruns notificados,
  ritmo de reloj, muestras limitadas, notas y eventos pendientes.
- `quit` **o EOF de stdin** cierra streams y procesos propios. Esperar salida del
  proceso y `event:"guard",preferencesUnchanged:true`. **No matar únicamente el
  proceso envoltorio**: hay un supervisor y un worker; un cierre forzoso del
  envoltorio no sustituye al protocolo de cierre.
- ACK MIDI indica aceptación en un frame del motor, **no** sonido ya oído.
  JSONL está acotado a 1 MiB por línea.

## Integración Node actual

> Fase 6: el host abre ahora el ASIO/WASAPI de cada perfil de salida, puede leer el piano con MIDI nativo
> y filtra (no rechaza) los mensajes no musicales. Estado actual y medidas en [`docs/PHASE6.md`](../docs/PHASE6.md).

`lib\live-host.mjs` implementa este puente con promesas identificadas, límites,
plazos y epochs de cancelación. El servidor expone `/api/live/status`,
`configure`, `midi`, `play`, `stop` y `close`; serializa cambios de ruta y espera
el cierre del motor anterior. La interfaz usa `LiveEngine`, reserva canal 1 al
guion y canal 15 al teclado virtual; conserva el canal recibido del piano.
Ante error muestra muestras/estado efectivo y pausa la pregunta.

Las reglas que guiaron la integración, ya implementadas, son:

1. `spawn` del Python aislado con `["-u","tools\\live-host.py"]`, `cwd` del proyecto
   y pipes. `readline` para stdout y mapa de promesas por `id`; esperar `ready` y
   comprobar la verificación de fábrica antes de `configure`.
2. No arrancar simultáneamente el Pianoteq standalone privado ni reproducir
   muestras por Web Audio para esa misma ruta. El host sustituye su salida, no
   añade una segunda cadena. Mantener los tokens/cancelaciones de la aplicación.
3. `/api/live/midi`: partir sus bytes de tres en tres y enviar `messages`
   en un único lote cuando sea posible. Conservar canal 0 para monitorización.
   Los atajos de pedales deben seguir filtrándose en la aplicación.
4. `/api/live/play`: validar los eventos originales `{t,notes,dur,vel}` y
   crear **cada** note-on y su note-off, canal 1, en `atMs`. Mantener el redondeo
   y el mínimo de 1 ms; velocidad igual a la conversión existente.
   **No alimentar el host con `schedule()` tal cual:** esa función ya elimina
   offs intermedios por conteo de referencias y provocaría un doble conteo.
   Dejar el reloj del guion al host, no a timers HTTP/Node.
5. Parada ordinaria → `stop`; parada total → `panic`; cambio de salida →
   `configure`; diagnóstico → `status`. Ante error, pausar sin puntuar y mostrar
   el estado efectivo; no presentar muestras como directo recuperado.
6. Apagado → `quit` o `stdin.end()`, esperar cierre. No adoptar Cantabile,
   otras instancias ni procesos por nombre. Si el ASIO está ocupado, fallar
   explícitamente. Mantener Local Control Off para monitorización física sin
   duplicar el sonido interno del piano.

## Archivos, reproducción y límites

```powershell
# Prueba rápida de referencia original, con protección automática.
tools\live-env\Scripts\python.exe tools\live-reference.py
# Render musical real, sin abrir salida de audio del VST.
tools\live-env\Scripts\python.exe tools\live-probe.py
# DSP, IR, cancelación, reataques y rechazo de estados incorrectos.
tools\live-env\Scripts\python.exe test\live-dsp.py
# Estado completo entre instancias y snapshot privado; sin salida física.
tools\live-env\Scripts\python.exe tools\live-state-probe.py
# Lotes MIDI, transición ASIO directa, configuración descartada, quit y EOF.
tools\live-env\Scripts\python.exe test\live-protocol.py
# Audio real: solo con exclusividad de pruebas sonoras y volumen físico bajo.
tools\live-env\Scripts\python.exe test\live-hardware.py --seconds 20
# Se pueden seleccionar casos para evitar repetir toda la batería.
tools\live-env\Scripts\python.exe test\live-hardware.py --seconds 20 --case shared --case topping64
# Integración HTTP real y memoria/clock a 30/60/90/120 s; Oído cerrado.
tools\live-env\Scripts\python.exe test\live-integration.py --seconds 120
```

Implementación: `tools\live-host.py`, `live-core.py`, `live-guard.py`.
Pruebas: `test\live-dsp.py`, `live-protocol.py`, `live-hardware.py`, `live-integration.py`;
probes: `tools\live-probe.py`, `live-reference.py`, `live-state-probe.py`.
Resultados no sensibles: `test\out\live-probe.json`, `live-reference.json`,
`live-hardware.json`, `live-hardware-exploratory.json`, `live-protocol.json`,
`live-final-check.json`, `live-state.json`, `live-state-final.json`.
Comprobación histórica a las **15:13:31 +01:00**: referencia y render musical
renovados, siete tests DSP y protocolo completos correctos, pánico sin underruns
notificados ni exceso del presupuesto medido. Preferencias y predeterminado
preservados; picos finales de ambos endpoints cero. No quedaban procesos
Pianoteq/Python, exports propios ni bytecode propio; el entorno se conserva.
Revisión offline posterior, comprobada a las **15:37 +01:00**: nueve tests,
restauración desde disco y render musical de 88 teclas correctos. Snapshot y
metadatos privados presentes; ninguna regla Allow para otras identidades,
ninguna carpeta auxiliar de referencia ni fixture restante. Las preferencias
originales continuaron idénticas; no se repitieron mediciones físicas.
La integración posterior añadió 120 s de ruta Node/USB, IR propia/bypass,
cancelación, recuperación TOPPING y cierre cotidiano del árbol completo.
La revisión final pasó 11 pruebas DSP y render real: separar el canal de guion
no corta la nota viva; dos ataques vivos y un off se amortiguan realmente en el
VST. No se atribuye ese render offline a una tecla física.

El entorno de dependencias es necesario para reutilizar el host; no es un
temporal ni contiene copias de preferencias. No versionar entornos ni estados
del instrumento.

No se han probado sesiones largas, desconexiones físicas, todos los máximos de
polifonía/velocidad, escucha, calibración de sala ni latencia acústica. El techo
es de muestras, no de pico verdadero ni de nivel acústico seguro. WASAPI compartido
puede atravesar APOs ya existentes; el modo seco del host no deshace esa configuración.

Python y las asignaciones/locks del wrapper no ofrecen tiempo real duro. El código
público consultado de Pedalboard prepara VST en modo offline aun cuando sus buffers
se consumen en vivo; no se afirma un contrato VST3 `kRealtime`. Si se exige
selección de presets arbitrarios, garantías estrictas o menor
latencia comprobada, la siguiente vía es un host nativo con estado completo y
medición física de ida/vuelta, no declarar esta integración perfecta ni forzar
WASAPI exclusivo fijo. La elección actual conserva compartido 128 y el
standalone ASIO seco: no se atribuye a los benchmarks una superioridad perceptiva.

**Presets (fase 8).** El selector de timbres de Oído no actúa sobre este host. Cambia el preset solo
en el Pianoteq standalone privado, mediante `getListOfPresets`, `loadPreset` y una lectura posterior
con `getInfo` (`lib\pianoteq-presets.mjs`; validación con `node tools\preset-check.mjs`). Aquí se mantiene
el estado Warm verificado: cargar un archivo de preset en el VST no cambió el sonido (ver arriba), y
no hay una instancia independiente que confirme el estado efectivo de otro timbre con renderizados
comparables. Para extenderlo, haría falta comparar el render del VST con el del standalone con el mismo
preset y guardar un estado completo verificado por cada timbre.
## Fuentes consultadas

- [Pedalboard: instrumentos MIDI, timestamps y `reset=False`](https://spotify.github.io/pedalboard/reference/pedalboard.html).
- [Incidencia oficial: rutas VST3 de Windows](https://github.com/spotify/pedalboard/issues/433).
- [Convolution: normalización interna y trim](https://github.com/spotify/pedalboard/blob/master/pedalboard/plugins/Convolution.h).
- [ExternalPlugin: estados, preparación y modo de proceso](https://github.com/spotify/pedalboard/blob/master/pedalboard/ExternalPlugin.h).
- Implementación instalada `tools\live-env\Lib\site-packages\pedalboard\_pedalboard.py`:
  sondeo de rangos en `get_text_for_raw_value(..., slow=True)`.
- [sounddevice: activar ASIO antes de importar](https://python-sounddevice.readthedocs.io/en/latest/installation.html).
- [sounddevice: buffers, callbacks y latencia solicitada](https://python-sounddevice.readthedocs.io/en/latest/api/streams.html).
- [WASAPI/ASIO settings](https://python-sounddevice.readthedocs.io/en/latest/api/platform-specific-settings.html).
- [Microsoft: límite del medidor en exclusivo](https://learn.microsoft.com/en-us/windows/win32/api/endpointvolume/nn-endpointvolume-iaudiometerinformation).
- [Steinberg: presets y estado del componente](https://steinbergmedia.github.io/vst3_dev_portal/pages/Technical+Documentation/Presets+Program+Lists/Index.html).
- Ejecutable instalado `Pianoteq 9.exe --help`; API de la referencia propia
  `getInfo`, `getParameters`, `getAudioDeviceInfo` en su puerto localhost aislado.
