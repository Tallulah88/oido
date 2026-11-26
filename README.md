# Oído · práctica auditiva con tu piano

Abre **Oído** desde el escritorio o el menú Inicio; también puedes ejecutar `Oido.vbs`. Enciende el Clavinova, elige dónde escuchar y empieza un ejercicio. Responde tocando el piano; también funcionan el teclado de pantalla y el del PC.

La aplicación utiliza un perfil propio de Edge y un servidor local. El arranque habitual apaga el servidor y su Pianoteq privado después de unos 90 segundos sin actividad de la ventana. No cierra otros programas musicales.

## Ejercicios

| Ejercicio | Práctica y respuesta |
|---|---|
| **Notas en una tonalidad** | Una cadencia fija el contexto; identifica y toca el grado. La resolución a la tónica refuerza su función. Se acepta cualquier octava, salvo que actives «octava exacta». |
| **Intervalos al piano** | Reproduce la segunda nota desde una referencia indicada, **en su octava exacta**. Raíces variables; intervalos ascendentes, descendentes o simultáneos. |
| **Acordes e inversiones** | Reproduce una tríada mayor/menor y después disminuida/aumentada. Mantén tres teclas un instante. Se evalúan las clases de altura: se aceptan duplicaciones y otras octavas. «Con inversiones» varía lo que escuchas; **no exige reproducir esa inversión exacta**. |
| **Nota absoluta** | Práctica opcional de memoria de notas sin referencia explícita. No equivale a demostrar ni garantiza adquirir oído absoluto. |

Solo el primer intento de cada pregunta modifica la puntuación; tras tres errores se muestra la respuesta para que la reproduzcas. Repetir, pausar o reanudar marca la pregunta como asistida.

La preparación para subir de nivel exige ≥90 % de aciertos **sin ayuda**, en una ventana de `max(20, 3 × elementos)`, y al menos tres respuestas por elemento con ≥2/3 de acierto. Se retiró el límite obligatorio de cuatro segundos: buscar una tecla no es lo mismo que reconocer un sonido. Los tiempos se muestran como orientación, no como una prueba auditiva pura.

Las preguntas combinan dificultades recientes, variedad y repasos programados. El espaciado es una heurística de 1, 3, 7… hasta 30 días; los fallos vuelven antes y la ayuda no amplía el intervalo. **Preparación inmediata no significa retención a largo plazo.** Practica unos minutos en días distintos; alterna ejercicios y revisa las estadísticas por nivel, no solo el porcentaje global.

## Controles frente al piano

| Acción | PC | Piano, con controles de pedal activados |
|---|---|---|
| Repetir la respuesta sonora | `Espacio` | Pedal izquierdo |
| Repetir con referencia/cadencia | `Mayús + Espacio` | Toque breve del pedal central |
| Mostrar respuesta | `Enter` | Mantener central 0,8 s |
| Iniciar último ejercicio, avanzar introducción/resumen o continuar | `Enter` donde corresponda | Pedal central |
| Pausar/reanudar | `P` o botón | Central reanuda una pausa |
| Salir | `Esc` | — |
| Detener notas y pausar | Botón **■** de la cabecera | — |

El pedal derecho conserva su función musical. Con los atajos activados, los mensajes de los pedales izquierdo y central no llegan al motor de sonido; puedes desactivar los atajos para usarlos musicalmente. Las filas `Z…M` y `Q…U` sirven como piano en el PC.

## Sonido y salidas

**Auriculares:** Pianoteq en vivo, preset **Shigeru Kawai SK-EX Warm original**, sin corrección de sala. La monitorización permite oír lo que tocas con el volumen del piano al mínimo. Se usan preferencias privadas con la entrada MIDI nativa deshabilitada: así el piano no entra dos veces en Pianoteq ni elude el interruptor de monitorización. Tus preferencias originales se copian, no se editan.

**Altavoces del Clavinova:** muestras del mismo preset enviadas a **Line (Clavinova)** por USB, con tu IR de REW *bass boost* o plana. Se usa convolución sin normalización automática. No se cambia la salida predeterminada de Windows, que sigue siendo TOPPING en este equipo.

**Limitación importante:** la ruta corregida integrada **todavía no utiliza Pianoteq en vivo**. Las muestras tienen una sola capa de velocidad y una duración de 6,5 s; no reproducen todas sus resonancias ni su modelado continuo de pedales. Hay control de ganancia, compresión y un techo de muestras, no una garantía de pico verdadero ni de nivel acústico seguro.

La monitorización corregida por altavoces está desactivada inicialmente. Para activarla sin oír dos instrumentos, configura *Local Control Off* en el piano; Oído no cambia ese ajuste automáticamente. También puedes seleccionar el sonido interno del Clavinova en Ajustes.

Si Pianoteq falla, se intenta usar las muestras y se pausa la pregunta sin puntuarla. Puedes reanudarla con `P` o el pedal central. La recuperación del motor se intenta en segundo plano; el retorno al directo se hace al reanudar o entre preguntas, no cambiando el timbre a mitad de una.

Si el piano se desconecta, se intenta redetectarlo y la práctica se pausa. No se da por contestada la pregunta. Los mensajes de la cabecera distinguen problemas de MIDI, sonido y guardado.

### Correcciones de sala

En Ajustes puedes añadir una IR WAV mono/estéreo, de hasta 10 s y 50 MB. Se comprueban formato, estructura y valores inválidos; no se sobrescribe otra IR con el mismo nombre. Las propias se guardan en `data\ir`; las originales permanecen en `public\ir`. La corrección solo se aplica en el modo de altavoces.

Si faltan etiquetas de audio, pulsa **Buscar**. El permiso de micrófono permite enumerar dispositivos; **la app no graba el micrófono**. No se abre esa petición automáticamente al cambiar de modo. Comprueba que Windows permite `Line (Clavinova)` y que otro programa no ocupa su ASIO.

## Progreso y recuperación

El progreso está en `data\progress.json`; se escribe mediante archivo temporal, sincronización y renombrado. Se mantienen 30 copias diarias en `data\backups`. Un JSON dañado se conserva como `.damaged-…` y se intenta recuperar una copia válida. Los originales que necesitan reparación de formato se conservan también en `backups`.

Las escrituras comprueban una versión basada en el contenido del archivo. Una ventana antigua no puede pisar lo guardado por otra; se detectan también cambios externos y reinicios del servidor. Si falla la red, queda una copia pendiente en el perfil del navegador y se reintenta.

**Conflicto:** en Ajustes, **Exportar copia local y cargar el servidor** descarga tu copia antes de volver al archivo guardado. No fusiona automáticamente historiales ni sobrescribe el servidor. Si la carga falla, la copia local se mantiene. Para restauraciones manuales, cierra primero Oído y conserva ambos archivos.

No borres el perfil dedicado de Edge mientras haya cambios pendientes. Las copias locales y diarias no sustituyen una copia de seguridad del disco.

## Diagnóstico y límites de lo comprobado

**Ver diagnóstico** muestra motor, salida efectiva, estado del contexto de audio y versión de progreso. Los registros habituales están en `data\server.log` y `data\server.log.err`.

En la última prueba aislada se detectó el Clavinova, llegó audio corregido a su endpoint USB y funcionó el respaldo por TOPPING después de cerrar forzosamente **solo** el Pianoteq privado. Las preferencias originales y el progreso real quedaron byte a byte iguales. El búfer ASIO observado es 64 muestras a 44,1 kHz: unos **1,45 ms por búfer, no de latencia total**.

Se midieron 100 confirmaciones HTTP + JSON-RPC MIDI: mediana **1,147 ms**, p95 **11,301 ms**. No incluyen la tecla física, el sonido ni la conversión de audio. No se ha medido la latencia audible completa ni se ha validado el ciclo con tus pulsaciones reales o una escucha acústica. Consulta el registro de decisiones para el protocolo, resultados y alternativas.

## Desarrollo y mantenimiento

Requisitos de ejecución: Windows, Node.js ≥18, Edge y los recursos locales existentes. No hay compilación ni dependencias npm. Pianoteq es opcional para los ejercicios, aunque necesario para el sonido modelado.

```powershell
Set-Location C:\Copilot\oido
npm start
npm test
python test\e2e.py
```

`npm start` no tiene autoapagado; usa el acceso directo para el uso diario. `npm test` ejecuta 25 pruebas Node. El E2E usa Edge real, pero respuestas/pedales/desconexiones simulados y un servidor con archivos temporales; **no toca tu progreso**. Sus capturas están en `test\out`. Python necesita `playwright`, ya instalado; `--url` solo debe apuntar a un servidor de pruebas aislado.

Pruebas opcionales con software/hardware real:

```powershell
# Requiere Oído en :8765; mata una vez su Pianoteq privado y comprueba la recuperación.
python test\hardware.py
# Renderiza solo Do4 en una biblioteca temporal; prueba también un render fallido.
python test\rendering.py
```

La prueba de render requiere `mido`, `numpy` y `soundfile`, ya instalados. Para regenerar las 88 muestras, cierra Oído y ejecuta `python tools\render_samples.py`. Se usa una copia privada de preferencias en modo solo lectura; se valida toda la biblioteca antes de sustituirla y se conserva la anterior como `.backup-…`. Los WAV y preferencias temporales se eliminan.

La lógica musical, el modelo de datos, la persistencia y la programación MIDI están separados de la interfaz. `public\js\exercises.js` define la interfaz para nuevos ejercicios. El repositorio Git **local** conserva la versión anterior y esta fase; no incluye datos, muestras, IR ni preferencias/licencias. No se ha publicado nada.

Consulta [`docs/DECISIONS.md`](docs/DECISIONS.md) para decisiones, experimentos y límites, y `AGENTS.md` para retomar el desarrollo.
