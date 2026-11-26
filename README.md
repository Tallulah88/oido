# Oído · entrenador auditivo con piano

Tu ordenador toca y tú respondes **tocando la nota en el Clavinova**. Suena con **Pianoteq en vivo**, preset *Shigeru Kawai SK-EX Warm* sin modificar. Puedes escucharlo por los **auriculares del PC** o por los **altavoces del piano**, en este último caso con tu corrección de sala de REW.

## Cómo empezar

Abre el acceso directo **Oído**, que está en el escritorio y en el menú Inicio. También puedes hacer doble clic en `Oido.vbs`.

- Se abre la app en una ventana propia de Edge, que usa un perfil dedicado para no tocar tu navegador.
- Por detrás arrancan el servidor local y Pianoteq, este último en modo invisible.
- Al cerrar la ventana, ambos se apagan solos a los ~90 s.
- Enciende el piano cuando quieras; se detecta automáticamente, también si se apaga y se vuelve a encender.

En la cabecera ves en todo momento:

- **🎹 Clavinova**: el piano está conectado por MIDI.
- **🔊 Pianoteq · SK-EX · 1.5 ms**: motor de sonido y latencia. Si está en naranja, al pasar el ratón por encima se explica el motivo; haz clic para reintentar.
- **🎧 Auriculares / 🎹 Altavoces del piano**: dónde se escucha. Un clic cambia de modo y suena un acorde de confirmación.

## Ejercicios

| Ejercicio | Qué entrena | Cómo |
|---|---|---|
| **Notas en una tonalidad** (recomendado) | Oído relativo/funcional, el más útil para tocar, transcribir e improvisar | Suena una cadencia I–IV–V–I que fija la tonalidad y después una nota. Tócala en cualquier octava. Al acertar, suena su resolución a la tónica para afianzar la sensación de cada grado. |
| **Nota absoluta** | Reconocer cada nota por su "color" | Empieza con dos notas muy distintas (Do y Fa♯) y añade otra cuando dominas las anteriores. |

- **Progresión automática:** subes de nivel cuando dominas las notas actuales. Eso exige, en las últimas ≥20 respuestas, ≥90 % de aciertos, cada nota acertada al menos 2 de cada 3 veces y una mediana de respuesta ≤4 s.
- **Puntuación:** solo cuenta el primer intento. Tras 3 fallos se revela la nota y la tocas para fijarla.
- **Selección de preguntas:** se pregunta más lo que más fallas.
- **Estadísticas** (📈): aciertos por nota, tiempos de respuesta, racha diaria y confusiones frecuentes (por ejemplo, "3 → 2").
- **Nivel:** se puede cambiar a mano en Ajustes.

### Controles

| | Teclado del PC | Piano |
|---|---|---|
| Repetir la nota | `Espacio` | pedal izquierdo (una corda) |
| Repetir la cadencia | `⇧ Espacio` | pedal central (sostenuto) |
| No lo sé / continuar | `Enter` | — |
| Salir | `Esc` | — |

El pedal derecho (damper) se ignora a propósito, porque se pisa por costumbre al tocar. Sin piano también puedes responder con el ratón en el teclado de la pantalla, o con el teclado del PC (filas `Z`…`M` y `Q`…`U`).

## Dónde escuchar

### 🎧 Auriculares (modo por defecto)

- Pianoteq se ejecuta en vivo por su ASIO (Topping), con unos 1,5 ms de búfer. Es la mejor calidad posible: los acordes que se añadan en el futuro los simulará Pianoteq de verdad, con resonancias entre cuerdas, y no como una suma de grabaciones.
- **"Oír por aquí lo que toco"** (activado por defecto): lo que tocas en el Clavinova también suena por Pianoteq en tus auriculares. Así puedes estudiar con el volumen del piano al mínimo.
- No se aplica ninguna corrección de sala.

### 🎹 Altavoces del piano

- Las notas se envían a la salida de audio USB del Clavinova y pasan por un filtro de convolución con la **corrección de sala** elegida.
  - Viene incluida tu medición *CLP-825 · REW bass boost*, la misma que usas en Cantabile, y también la versión plana.
- **Añadir otras correcciones:** usa **Añadir…** para cargar cualquier respuesta al impulso en WAV, como las que exporta REW con *Export → Impulse response as WAV* en estéreo o mono. Se valida, se guarda en `data/ir/` y queda seleccionada. El botón ✕ quita las añadidas.
- Pianoteq no tiene convolución propia. Por eso en este modo suenan las **muestras del mismo SK-EX** renderizadas con Pianoteq (88 notas), y la corrección se aplica en el navegador.
- **"Oír lo que toco con este mismo sonido corregido"** reproduce tu interpretación como en tu configuración de Cantabile. Requiere poner *Local Control* en Off en el piano; si no, sonarían dos pianos.
- Si la salida del piano no está disponible, la app lo indica y suena por el PC mientras tanto.
- **Requisito:** Windows debe tener habilitada la salida *Line (Clavinova)*. Ya está habilitada, aunque **no** es la salida predeterminada, que sigue siendo el Topping.
  - Si algún día se deshabilita: *Configuración → Sistema → Sonido → Todos los dispositivos de sonido → Line (Clavinova) → Permitir*.
  - Si Cantabile está usando el ASIO del Yamaha, ciérralo antes.

Una tercera opción, en Ajustes, es usar el **sonido propio del Clavinova** a través de MIDI.

## Solución de problemas

- **"Piano no detectado":** enciende el piano (se apaga solo) y revisa el cable USB.
- **Pianoteq no disponible:** otro programa, como Pianoteq abierto o Cantabile, está usando el ASIO. La app pasa a las muestras automáticamente; cierra el otro programa y haz clic en la píldora de sonido.
- **Registro del servidor:** `data/server.log`.
- **Progreso:**
  - Se guarda en `data/progress.json`.
  - Hay copias diarias en `data/backups/`, de las que se conservan 30.
  - Desde Ajustes se puede exportar.

## Para desarrollo

- Requisitos: Node.js ≥18 y Microsoft Edge. Para las pruebas E2E, Python con `playwright`.
- `node server.mjs` arranca el servidor en http://localhost:8765, sin autoapagado.
- `node --test test/logic.test.mjs` ejecuta las pruebas unitarias de la lógica: teoría, progreso y ejercicios.
- `python test/e2e.py` lanza la prueba completa en Edge real, con el servidor en marcha. Usa el piano y Pianoteq reales si están disponibles. Las capturas se guardan en `test/out/`.
- `python tools/render_samples.py` regenera las muestras con Pianoteq.
- Estructura:
  - `server.mjs`: servidor estático, progreso, puente JSON-RPC con Pianoteq y correcciones.
  - `public/js/`:
    - `app.js`: interfaz y controlador.
    - `audio.js`: motores de sonido.
    - `midi.js`, `keyboard.js`.
    - `exercises.js`, `progress.js`, `theory.js`: lógica pura.
  - Para añadir un ejercicio nuevo (intervalos, acordes, melodías…), implementa la interfaz descrita al principio de `exercises.js`.

Las decisiones de diseño y los experimentos están en [`docs/DECISIONS.md`](docs/DECISIONS.md).
