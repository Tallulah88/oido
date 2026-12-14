# Oído · oído, lectura y piano

> *Ear training, staff reading and rhythm practice answered on a real MIDI piano. Local web app for Windows (Node.js + Edge/Chrome Web MIDI), Spanish UI, MIT license.*

Oído reproduce un sonido —una nota en contexto tonal, un intervalo, un acorde, una melodía o un ritmo— o muestra una partitura, y tú respondes **tocando tu piano digital** conectado por USB/MIDI. Evalúa la respuesta, explica el error, enseña lo que aún no dominas y programa repasos según tu progreso. Ocho modalidades, práctica diaria guiada, estadísticas por contexto y control desde los pedales.

Se desarrolló para un equipo concreto (Yamaha Clavinova CLP-825, Pianoteq 9 con el Shigeru Kawai SK-EX y unos auriculares Sennheiser HD 650 con un DAC TOPPING), pero funciona con cualquier teclado MIDI y sin Pianoteq.

## Empezar desde este repositorio

Requisitos: **Windows 10/11**, [Node.js](https://nodejs.org) ≥18 y **Microsoft Edge o Google Chrome** (Web MIDI). No hay dependencias npm ni compilación.

```powershell
git clone https://github.com/Tallulah88/oido.git
cd oido
npm start          # o: node server.mjs
```

Abre `http://localhost:8765` en Edge o Chrome, permite el acceso MIDI y conecta el teclado. También puedes ejecutar `Oido.vbs`: abre Edge con un perfil propio y apaga el servidor unos 90 s después de cerrar la ventana. Sin piano puedes responder con el teclado de pantalla o las filas `Z…M`/`Q…U` del PC. El progreso se guarda en `data\` (excluido de Git).

Elige el motor en **Ajustes → Sonido**.

1. **Pianoteq en vivo** usa el plugin VST3 con el preset *Shigeru Kawai SK-EX Warm*. Requiere la instalación con licencia de Pianoteq y el [entorno Python del motor en vivo](tools/live-README.md). Si falla, Oído intenta usar el sonido del navegador por la misma salida.
2. **Pianoteq como aplicación** usa la salida de audio elegida en **Opciones → Dispositivos** de Pianoteq. En una instalación nueva, elige una salida allí, cierra Pianoteq y pulsa el indicador de sonido de Oído para reintentar. Oído usa una copia privada de las preferencias.
3. **Muestras en el navegador** usa las 88 muestras que `python tools\render_samples.py` puede generar en `public\samples` con Pianoteq instalado. Cuando faltan, se usa un piano sintético. Las muestras quedan en el equipo por la licencia de Pianoteq.
4. **Instrumento MIDI** envía las notas al teclado para que suenen con el timbre del propio instrumento.

La ruta con corrección de sala por los altavoces del piano (`tools\live-*`, Python 3.12) y las IR de `public\ir` son específicas del equipo original; consulta [`tools/live-README.md`](tools/live-README.md) si quieres adaptarlas. Ningún dispositivo está fijado en el código: las salidas se configuran como perfiles en Ajustes.

El resto de este documento describe el uso cotidiano en el equipo original.

## Uso cotidiano

Abre **Oído** desde el escritorio, el menú Inicio o `Oido.vbs`. Conecta el piano y elige dónde escuchar. El perfil de Edge es propio de la aplicación. Edge gestiona los permisos. Si quieres usar el piano, permite MIDI cuando lo solicite. Si lo has bloqueado, revisa los permisos del sitio en ese mismo perfil y pulsa **Reintentar MIDI** en Inicio. Puedes seguir practicando con el teclado de pantalla. Si otra copia ocupa el puerto o el código de la ventana ha cambiado, el lanzador lo indica. Guarda y exporta cualquier trabajo pendiente antes de cambiar de instalación. El cierre de la salida de audio y el apagado del servidor son independientes.

**Comprobar la instalación en Windows.** Desde su carpeta, ejecuta `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\start.ps1 -Comprobar`. Localiza Edge, inicia un servidor temporal en un puerto libre y verifica la identidad, la página, el contenido de `app.js` y el cierre. La prueba usa datos vacíos, sin abrir el perfil, activar el audio ni conectar el piano. También se puede llamar a `cscript.exe //nologo Oido.vbs /comprobar` para comprobar la cadena del acceso directo en silencio (código de salida 0 si funciona).

**Para empezar hoy**, elige el tiempo disponible (5, 12 o 25 minutos) y un objetivo. Despliega **¿Por qué esta práctica?** para ver la duración orientativa, el motivo de cada bloque o cambiar una propuesta. En la primera sesión se ofrece una muestra corta. Puedes terminar antes, repetir un taller o continuar por tu cuenta. Con **Hoy solo tocar** vas directamente a tu selección de Canciones. **Retomar** reconstruye el último objetivo compatible. Una toma interrumpida comienza desde el principio del tramo.

Sin piano, las teclas de pantalla y del ordenador permiten explorar alturas, contestar de oído y marcar el pulso. Para comprobar una interpretación al piano usa exclusivamente MIDI. Una toma continua interrumpida, sin ataques o con entrada de piano no verificable queda como ensayo. Conserva las pistas útiles para volver a tocar. [Guía de la revisión y comprobaciones pendientes](docs/PHASE15.md).

## Ejercicios

| Ejercicio | Práctica y respuesta |
|---|---|
| **Notas en una tonalidad** | Una cadencia fija el contexto; identifica y toca el grado. La resolución a la tónica refuerza su función. Se acepta cualquier octava, salvo que actives «octava exacta». |
| **Intervalos al piano** | Reproduce la segunda nota (la más aguda si suenan juntas), **en su octava exacta**. En un unísono, toca la referencia. Repetir vuelve a tocar las dos notas. |
| **Acordes e inversiones** | De tríadas mayores/menores a disminuidas/aumentadas y séptimas mayor, menor, dominante y semidisminuida. Aprende cada componente antes del acorde completo. Mantén sus **tres o cuatro clases de nota** un instante: duplicar una octava no añade otra clase. «Con inversiones» varía lo escuchado; exigir el bajo exacto es opcional. |
| **Progresiones y cadencias** | Tras la cadencia suena una progresión de 3–4 acordes con buena conducción de voces; toca **el bajo de cada acorde en orden**, en cualquier octava. Seis niveles: I–V, +IV, +vi, +ii, menor (i, iv, V, VI) e **inversiones** (I⁶, V⁶, ii⁶ y el seis-cuatro cadencial), donde el bajo ya no es la fundamental. La corrección muestra los grados en números romanos y nombra la cadencia (perfecta, plagal, semicadencia, rota). |
| **Memoria de melodías** | Escucha toda una frase de 3–5 notas antes de responder. Reproduce las alturas en orden y en la misma octava; la primera nota sirve de referencia. Las frases, tonalidades y direcciones cambian. Se identifica la primera nota equivocada; **el ritmo no se puntúa**. |
| **Partitura y piano** | Ocho niveles: referencias, líneas/espacios, líneas adicionales y frases de tres notas; después **fragmentos originales de cuatro compases**, tonalidades con armadura, alteraciones y puntillos, **doble pentagrama** con ambas manos y ocho compases a dos manos. En las piezas eliges **estudio** (tempo libre, cada nota espera a la correcta) o **lectura a tempo** (claqueta de entrada, sin detenerse, corrección al final con **alturas, ritmo y continuidad por separado** y cada error localizado por compás y pulso). **La pregunta no reproduce la respuesta**; escuchar el modelo cuenta como ayuda. |
| **Pulso y ritmo** | Del compás de 4/4 a **frases de varios compases** con subdivisiones, silencios, síncopas, ligaduras y semicorcheas. Imitar de oído o leer sin oír el modelo; tempo de 40–160/min. La corrección distingue tempo, ataques omitidos o añadidos y colocación, y propone una acción («repite el compás 2 contando “1 y 2 y”»). Se evalúan los ataques, **no las duraciones, el pedal ni la sincronización acústica**. |
| **Aplicación musical** | Recorrido corto con piezas originales: oír un patrón, reconocerlo entre partituras parecidas, tocarlo despacio por manos y después integrarlo en una frase nueva a dos manos. Si te atascas, te propone la siguiente acción concreta. |
| **Canciones** | Repertorio de canciones populares de dominio público en cuatro niveles. **A mi ritmo**: la partitura espera sin límite; para un acorde, mantén pulsadas juntas sus teclas. **Con ritmo**: cuenta de entrada, compás actual resaltado y corrección al final, incluso si la partitura contiene un silencio largo. Puedes elegir del 50 % al 125 % del tempo recomendado, activar el metrónomo, practicar una mano mientras suena la otra o repetir una sección. **Escuchar** reproduce ambas manos cuando están escritas. El informe separa alturas, ritmo y continuidad y propone un próximo paso. |
| **Nota absoluta** | Práctica opcional de memoria de notas sin referencia explícita. No equivale a demostrar ni garantiza adquirir oído absoluto. |

### Cómo combinar las actividades

- **Oído.** Después de identificar un grado, abre **Producir y recordar**. Imagina la respuesta antes de tocarla. Practica el centro tras un silencio o un distractor y contrasta mayor y menor. En **Eco y transporte**, conserva el contorno, las distancias y, cuando se pida, el registro y el ritmo. En progresiones, escuchar el bajo y explicar la función son tareas distintas.
- **Ritmo y lectura.** En **Pulso interior y silencios** sigue sin clic, omite un apoyo y vuelve a entrar. Compara los mismos ataques con un silencio o con una nota larga. Pasa a **Leer dos compases**, elige una dificultad y recorre la frase sin detenerte. Si oyes la solución, pasa a lectura preparada.
- **Aplicación musical.** Escucha, elige una grafía, ensaya cada mano o pasa al conjunto. Elige qué voz quieres destacar, toca y anota tu impresión. Puedes probar un transporte de oído. Las decisiones expresivas son tuyas y la pieza queda identificada como preparada.
- **Repertorio.** Elige mano, recorrido y sección. Si reaparece un problema, **Ensayar enlace** aísla la llegada con su preparación y permite volver al contexto original. El ensayo local carece de nota. El informe de la interpretación completa permite comprobar la mejora. Cuando un enlace que se resistía sale bien, el plan deja de proponer ese ensayo. Otro día puede ofrecerte **Sin ensayo previo**. Toca el pasaje entero antes de consultar el modelo. Solo después se indica cómo salió la entrada concreta. Puedes seguir practicando la obra cuando quieras.

**Elegir nivel.** Cada ficha conserva el nivel elegido. La prueba opcional de lectura usa el tempo libre y la de ritmo mantiene el modelo y el tempo elegidos. La recomendación depende de las condiciones de la prueba. Puedes consultar **Aprender / recordar** sin perder tu selección. Una ayuda, una solución revelada sin respuesta y un intento correcto sin ayuda dejan registros distintos.

**Qué significa «preparado».** En lectura de piezas, para avanzar se necesitan al menos seis de las últimas ocho interpretaciones a tempo sin ayuda, con cobertura por tipo. El estudio a tempo libre se registra aparte. En un ejercicio completo a tempo se comprueban alturas (≥90 % si se piden), ritmo (≥85 % si puede medirse), continuidad, omisiones y velocidad (88–112 % de la pedida). Las frases de ritmo también exigen demostrar la figura trabajada. Estos umbrales orientan la práctica en condiciones concretas. Comprueba después si puedes recuperar, variar y aplicar el material en otra obra. [Criterios y evidencia](docs/RESEARCH.md) · [Qué cambia en esta revisión](docs/PHASE15.md).

**Tus propias canciones: transcripción fuera de Oído e importación JSON.** En **Canciones**, **Kit de transcripción para IA** descarga un ZIP con la especificación del formato, un validador portable (`node oido-validar.mjs archivo.json`), el prompt maestro y ejemplos. Adjunta el kit y el PDF a la IA que prefieras, descarga el JSON que entregue y pulsa **Importar canciones (JSON)**. Puedes seleccionar o arrastrar varios archivos. Oído los valida con su propio validador, muestra errores por compás y un informe de contenido, y permite ver y escuchar cada partitura. Añade las canciones sin reiniciar. Guarda el original y el informe de la IA fuera de Oído. Detecta duplicados y versiones. Al actualizar se protege la versión anterior y se mantiene la identidad del arreglo. Cada revisión musical separa sus resultados. **Deshacer** comprueba los archivos antes de revertir la importación. Un JSON válido no garantiza que sea fiel al original: compáralo con el PDF. Detalles en [`docs/IA-TRANSCRIPCION.md`](docs/IA-TRANSCRIPCION.md).

También puedes copiar archivos `.json` en `data\songs\` (junto a `progress.json`; esa carpeta no se sube a Git) y reiniciar Oído: aparecen en la ficha de Canciones marcados como «biblioteca». Un archivo con errores no impide cargar los demás: la ficha lista cada archivo defectuoso con el compás o campo que falla. Así puedes transcribir arreglos con derechos (por ejemplo, de un libro o curso que tengas) para tu uso personal sin publicarlos.

La biblioteca acepta hasta 300 archivos JSON. El importador admite hasta 60 por lote y 512 KiB por archivo. Si cambian los datos después de previsualizar, revisa el lote de nuevo. En el historial puedes consultar operaciones y archivos fuera del límite. Si renombraste manualmente una partitura y hay una coincidencia inequívoca de contenido, **Recuperar historial** permite confirmar la asociación o deshacerla. Conserva juntos los archivos de `data`, incluido el índice. Los adjuntos históricos permanecen intactos y fuera de la interfaz.

**Transportar una canción.** En **Canciones → Transportar**, elige una tonalidad del mismo modo mayor o menor, o introduce semitonos positivos o negativos. La vista previa, el modelo sonoro, las teclas, la práctica MIDI y el acompañamiento usan la misma partitura transportada, incluidas las modulaciones y los cifrados. **Restaurar original** recupera exactamente el original; nunca se reescribe el JSON. El progreso se separa por intervalo y tonalidad, conservando el anterior. Se mantienen los dedos escritos (pueden resultar incómodos). Si alguna nota de la sección sale del piano de 88 teclas, se avisa y no se inicia la práctica: no se cambian octavas ni se borran notas. No se cambia el modo ni se exporta una copia transportada.

### Formato de canción local

```json
{
  "title": "Noche de paz", "composer": "F. X. Gruber", "arranger": "Yo", "source": "Libro X",
  "level": 2, "key": "C", "time": [3, 4], "bpm": 75, "pickup": 0,
  "rh": "G4q./3 A4e/4 G4q | E4h. | …",
  "lh": "C3q [E3 G3 C4]h | C3q [E3 G3 B3]h | …",
  "chords": "C | Cmaj7 | … | C G7@3",
  "sections": [{ "name": "Frase 1", "from": 1, "to": 4 }],
  "notes": "Consejo que se muestra en la ficha."
}
```

- Cada compás se separa con `|`. Una nota es `Nombre+octava` (`C4` es el Do central; `F#4`, `Bb3`) seguida de la duración `w h q e s` (redonda a semicorchea). Después, en este orden y opcionales: `.` puntillo, `~` ligadura a la siguiente, `/3` digitación (`/531` en un acorde) y `^` calderón (la app espera). `[C3 E3 G3]h` es un acorde y `rq` un silencio de negra.
- `level` va de 0 (iniciación) a 3 (avanzado); `time` admite `[numerador, 4]` y `[6, 8]`; `bpm` y `pickup` se expresan en negras por minuto y negras, respectivamente. Los compases con anacrusa se numeran desde 0. `key` admite tonalidades mayores y menores como `G`, `F`, `Am`.
- `chords` es opcional: un segmento por compás, `%` para uno vacío y `Sím@pulso` para colocar un cambio dentro del compás. `sections` usa los números de compás impresos; si no hay, se proponen frases de 4 u 8 compases.
- Las alturas son las que suenan: si la partitura lleva `8va`, escríbelas una octava más arriba.
- En Canciones, **A mi ritmo → Mostrar notas y teclas** muestra los nombres en toda la partitura y marca las teclas exactas del siguiente ataque. Una nota ligada conserva su nombre, pero no pide repetir la tecla.
- **Escuchar modelo** sigue la partitura e ilumina las teclas mientras se tocan. Una marca breve señala cada pulsación, incluso si la tecla ya estaba iluminada; una ligadura se mantiene sin volver a marcarse. Sus cabezas cambian de azul (sonando) a verde (recorrido completado) una a una; la ligadura no se confunde con un arco de fraseo.
- Añade `!` al final del acorde para una línea de arpegio sin flecha, `!up` para una flecha ascendente o `!down` para una descendente (por ejemplo, `[C3 E3 G3]h.!down`). **Escuchar modelo** muestra cómo puede sonar; la corrección no exige la dirección. En **A mi ritmo** puedes tocar el acorde junto o nota a nota.
- Para escribir un adorno en una nota, añade `@g` (apoyatura), `@m` (mordente inferior) o `@p` (mordente superior), seguidos de la altura auxiliar. Ejemplos: `A4h.@gB4`, `C5q@mB4`, `B4q@pC5`. **Escuchar modelo** toca una realización sin alargar el compás. Los objetivos de práctica siguen siendo las notas principales; la corrección no evalúa la ejecución del adorno como tal.
- Más duraciones: `t` es fusa; añadir `3` crea un tresillo (`C5e3 D5e3 E5e3` ocupa una negra) y `2` un dosillo sin puntillo (`C5e2 D5e2` ocupa una negra con puntillo). En un acorde, `~` puede ir en una sola nota: `[D5~ F#5]h.`.
- Indicaciones entre notas (solo cambian el dibujo, nunca la altura): `{treble}` / `{bass}` cambian la clave del pentagrama desde ese punto, y `{8va}`, `{8vb}`, `{loco}` abren o cierran una línea de octava. `rhClef` / `lhClef` (`"treble"` o `"bass"`) fijan la clave inicial de cada mano.
- `rh2` / `lh2` son una segunda voz opcional en el mismo pentagrama (plicas arriba la primera y abajo la segunda). Deben tener los mismos compases que su mano; en los compases donde esa voz calla, escribe un silencio (no se dibuja).
- `changes` cambia tonalidad o compás en un compás impreso: `"changes": [{ "bar": 8, "time": [5, 4] }, { "bar": 9, "time": [4, 4] }, { "bar": 17, "key": "F" }]`.
- `tempoChanges` indica cambios escritos de tempo: `"tempoChanges": [{ "bar": 8, "bpm": 72 }, { "bar": 12, "beat": 2.5, "bpm": 92 }]`. `beat` es el pulso escrito empezando por 1 (por defecto, el primero del compás). Usa `bpm` fuera de la lista para el tempo inicial. La partitura muestra las marcas originales; el porcentaje elegido escala por igual la entrada, el metrónomo, el modelo y la corrección. Una sección empieza al tempo escrito en su primer pulso.
- `openingTempoText` añade una indicación escrita al tempo inicial (por ejemplo, `"openingTempoText": "Tempo rubato"`). Es informativa: no inventa un intervalo de flexibilidad ni se repite en las secciones posteriores.
- `tempoDirections` transcribe indicaciones de tempo cualitativas cuyo compás se conoce: `"tempoDirections": [{ "kind": "rit", "bar": 7 }, { "kind": "aTempo", "bar": 9 }]`. Admite `moltoRubato`, `rubato`, `rit`, `moltoRit`, `accel`, `pocoAdagio`, `pocoAllegro` y `aTempo`. Se muestra una marca por compás, sin inventar un pulso de anclaje. **Escuchar** propone un fraseo cuando hay una marca posterior que permite acotar el cambio: muestra el sentido del cambio, no sus valores obligatorios. No automatiza un rubato general. El metrónomo, el acompañamiento y el cursor guiado conservan el reloj de práctica y los cambios metronómicos escritos.
- `freeEnding: true` muestra el cierre libre. En formatos 1–2 se conserva la regla original de una tríada mayor/menor que ocupa el compás final. En formato 3, el último acorde puede aparecer tras otras figuras dentro del compás final y tener dos o más alturas, incluidas extensiones; Oído permite inversiones y duplicaciones, mantiene opcionales los tonos parentetizados y no admite notas ajenas al acorde. Las continuaciones ligadas del acorde no generan nuevos ataques.
- `expression` marca pasajes donde la partitura admite cambios de pulso, sin imponer un MIDI modelo: `"expression": [{ "kind": "rit", "from": 7, "to": 8 }]`. Los compases son impresos e inclusivos y no pueden solaparse. `rit` y `rall` toleran principalmente alargar los intervalos, `accel` acortarlos y `rubato` ambas cosas. En **Con ritmo**, con el metrónomo o la otra mano activos, la corrección y el cursor usan el pulso de la guía (incluida su duración de referencia para los calderones); no siguen al pianista. Sin esas guías, la corrección admite variaciones acotadas en los pasajes expresivos y calderones, y calcula el tempo medio en los tramos estables. Si hay indicaciones de ese tipo, la partitura se desplaza a mano en una toma sin guías. Para detenerte el tiempo que quieras, usa **A mi ritmo**.

**Formato 2** (`"format": 2`) añade repeticiones con casillas de 1.ª/2.ª/n.ª vez, repeticiones abiertas, D.C./D.S./Coda/Fine, mano independiente del pentagrama (`:lh`, `:rh`, `:up`, `:down`), notas opcionales entre paréntesis, digitación parcial de acordes, swing, rit./accel. con curva de tempo real, pedal, arpegios entre pentagramas y cifrados complejos. En formato 2 las repeticiones se practican desplegadas por defecto; en formato 1, tal como están escritas, salvo que elijas desplegarlas. Los archivos sin `format` siguen siendo formato 1 y no cambian de comportamiento.

**Formato 3** (`"format": 3`) permite ligar cabezas opcionales y obligatorias en cualquier combinación, distinguir notas realmente opcionales `(E4)` de notas obligatorias con paréntesis editoriales `((E4))`, y escribir cierres libres con acordes extendidos dentro del compás final. En una cadena ligada, solo el primer ataque decide si hay que tocarla; las continuaciones sostienen la misma nota y nunca piden un nuevo ataque. Los formatos 1 y 2 conservan su semántica. La referencia completa está en [`docs/ia/especificacion.md`](docs/ia/especificacion.md) y el kit se genera con las reglas y el validador reales de Oído.

Las canciones incluidas son arreglos propios y sencillos de melodías de dominio público; no se copian arreglos editados por terceros.

Al empezar una sección aislada se vuelven a atacar las notas ligadas desde el compás anterior: no venías tocándolas. En la canción completa las ligaduras se conservan. **A mi ritmo** no impone un reloj: mientras mantienes físicamente la tecla, toda la cadena indica que sigue sonando; las cabezas no se dan por completadas hasta avanzar a la siguiente figura. Si la sueltas, se distingue el corte; el pedal puede prolongar el sonido, pero no sustituye la tecla. Un reataque innecesario se señala sin penalizar el estudio. **Con ritmo** y **Escuchar modelo** actualizan cada cabeza por su posición musical; en Con ritmo el reataque cuenta como ataque añadido y se localiza. En todos los modos se puntúan ataques y alturas, no cuánto dura cada tecla, el pedal ni la latencia de la primera nota respecto a la claqueta. Con un único ataque no se muestra puntuación de ritmo. El formato JSON no importa PDF o MIDI ni reproduce dinámicas ni curvas expresivas. Los márgenes de práctica permiten variantes temporales, pero no califican la calidad del fraseo.

Con una guía sonora activa, la puntuación de ritmo mide si tus ataques se van separando del pulso de referencia. El tempo mostrado sigue siendo el que tocaste: una ejecución regular, pero más lenta que la guía, no aparece como sincronizada. Sin guía, el análisis utiliza tu pulso estimado y no arrastra el desfase de un compás a los siguientes. Sigue comprobando el intervalo antes del primer ataque de cada compás y la subdivisión dentro del compás. Si un calderón permite demorar la reanudación entre dos ataques consecutivos, Oído no impone una duración máxima: sigue señalando entradas anticipadas u omisiones y comprueba los ataques de la otra mano que caen dentro del calderón. En una toma sin guía con calderones internos, pulsa **Enter** al acabar; así el cierre automático no interrumpe una pausa expresiva.

Una indicación de rubato invita a flexibilizar el fraseo, no fija un porcentaje de variación ni exige recuperar el tiempo en cada compás. Con indicaciones cualitativas o un inicio en rubato, la toma sin guía no tiene cursor a velocidad fija ni se cierra automáticamente: al terminar, pulsa **Enter**, usa **Terminar** o mantén el pedal central si está configurado como control. La revisión muestra notas omitidas, distintas o de más y señala subdivisiones claramente desplazadas respecto a los ataques vecinos, sin comparar toda la frase con un solo BPM ni registrar un aprobado o suspenso. Un fragmento posterior a una indicación mantiene ese modo mientras no conste una vuelta al tempo; no vuelve a imprimir la indicación que queda fuera del fragmento.

**Tema.** Ajustes → Visualización → Tema: «Como el sistema» (por defecto, sigue el modo claro u oscuro de Windows y cambia en vivo), «Claro» u «Oscuro». La partitura y el teclado conservan sus colores en ambos.

**Aprender / recordar** ofrece explicaciones, modelo sonoro y, en lectura, ritmo y acordes, práctica interactiva sin puntuación. Puedes probar desde el piano o el teclado de la explicación y continuar cuando lo comprendas. En lectura se enseñan referencias y distancias, no una posición fija de la mano.

Solo el primer intento de cada pregunta modifica la puntuación; tras tres errores se muestra la respuesta para que la reproduzcas. Una pregunta repetida o reanudada antes de responder cuenta como asistida. Si ya estaba puntuada al pausar, conserva su resultado.

La preparación para subir de nivel exige ≥90 % de aciertos **sin ayuda**, en una ventana de `max(20, 5 × elementos)`, y al menos tres respuestas por elemento con ≥80 % de acierto. Se separan los contextos: acertar intervalos ascendentes no acredita los armónicos, ni una tonalidad fija otra diferente. No hay límite obligatorio de cuatro segundos: buscar una tecla no es lo mismo que reconocer un sonido. Los tiempos se muestran como orientación, no como una prueba auditiva pura.

Las preguntas combinan dificultades recientes, variedad y repasos programados. El espaciado es una heurística de 1, 3, 7… hasta 30 días; los fallos vuelven antes y la ayuda no amplía el intervalo. **Preparación inmediata no significa retención a largo plazo.** Practica unos minutos en días distintos; alterna ejercicios y revisa las estadísticas por nivel, no solo el porcentaje global.

**Tu práctica de hoy** puede incluir una recuperación pendiente de un nivel anterior sin cambiar el nivel elegido. El plan evita presentar como repaso en frío una actividad recién practicada. Si hay observaciones suficientes, propone trabajar una dificultad recurrente. También reserva espacio para variar o volver al repertorio cuando cabe en el tiempo elegido. Se reajusta entre actividades. Los bloques de un plan se pueden completar sin cambiar de nivel. El pedal central inicia y continúa si activas los atajos.

**Probar otra tonalidad** comprueba los grados ya disponibles en raíces cambiantes sin alterar tu tonalidad habitual ni subir automáticamente el nivel. En acordes, **reproducir también la inversión** exige la misma clase de nota en el bajo, aunque se permiten otras octavas; por defecto continúa desactivado.

Las estadísticas nuevas distinguen respuestas sin ayuda, variantes nuevas en el registro conservado y comprobaciones después de ≥20 h sin exposición **registrada en Oído**. Una pregunta abandonada, una explicación o una repetición también cuentan como exposición. No se reconstruyen estos datos a partir del historial antiguo, que no permite distinguirlos con fiabilidad; se conservan sus niveles y totales. Se guardan hasta 500 respuestas detalladas por ejercicio, incluyendo contexto, fecha, ayuda y posición del error melódico. Oído no conoce tu práctica externa, y estos datos no demuestran por sí solos eficacia pedagógica ni transferencia a una obra real.

La selección de preguntas, repasos, introducciones y consejos utiliza ahora **el contexto y nivel actuales**, no el porcentaje histórico agregado. Cambiar tonalidad, modalidad, registro, clave, inversión o tempo no acredita automáticamente el nuevo contexto. Se conservan como máximo 32 contextos por ejercicio. Al salir uno de la ventana deja de orientar las sugerencias, aunque permanecen sus totales históricos.

En ritmo se distinguen cantidad de ataques, velocidad media y subdivisión. El primer ataque establece el origen relativo. Un ataque extra al final también cuenta. La tolerancia del 12 % se aplica a la velocidad. Los silencios y prolongaciones con idénticos ataques pueden requerir una comparación auditiva. Una indicación de primera entrada respecto al sonido necesita una referencia de reloj disponible y solo sirve de orientación.

## Controles frente al piano

| Acción | PC | Piano, con controles de pedal activados |
|---|---|---|
| Repetir el modelo (solo la entrada en ritmo por lectura) | `Espacio` | Pedal izquierdo |
| Repetir con referencia/cadencia | `Mayús + Espacio` | Toque breve del pedal central |
| Mostrar respuesta | `Enter` | Mantener central 0,8 s |
| Iniciar práctica del día, avanzar introducción/resumen o continuar | `Enter` donde corresponda | Pedal central |
| Pausar/reanudar | `P` o botón | Central reanuda una pausa |
| Salir | `Esc` | — |
| Detener notas y pausar | Botón **■** de la cabecera | — |

El pedal derecho conserva su función musical. Con los atajos activados, los mensajes de los pedales izquierdo y central no llegan al motor de sonido; puedes desactivar los atajos para usarlos musicalmente. Las filas `Z…M` y `Q…U` sirven como piano en el PC. El teclado virtual permite acordes sin sustituir el guion de escucha. Con `Tab` entra en él, navega con flechas/Inicio/Fin y toca con `Espacio` o `Enter`; soltar la tecla o perder el foco libera la nota.

## Sonido y salidas

El sonido se organiza en **perfiles de salida** con el nombre que tú elijas («Auriculares», «Monitores», «Interfaz USB»…). Oído no supone qué hay al otro lado: un perfil es solo *qué suena, por dónde y cómo*. En Ajustes puedes crear, duplicar, renombrar y eliminar perfiles (hasta 8); cada uno guarda:

- **Motor:** Pianoteq en vivo (VST3 en un host propio, mínima latencia), Pianoteq como aplicación, muestras del navegador (sin Pianoteq) o **instrumento MIDI** (las notas suenan con el sonido interno de tu teclado).
- **Controlador y dispositivo:** ASIO, WASAPI compartido o WASAPI exclusivo, con el nombre exacto del dispositivo.
- **Búfer**, **frecuencia de muestreo**, **corrección acústica** (IR opcional), **ganancia en dB** y si se **monitoriza** lo que tocas.

**Timbre de Pianoteq.** Con un perfil del motor *Pianoteq como aplicación*, Ajustes → Sonido muestra el catálogo real de la instalación (preset y banco) y solo ofrece los timbres con licencia; el efectivo se lee de Pianoteq después de cambiarlo y la elección se recuerda. Si el preset ya no existe, se recupera el anterior. El valor inicial es **Shigeru Kawai SK-EX Warm** original. El directo (VST) mantiene siempre su estado Warm verificado: no se pudo confirmar de forma fiable otro timbre en esa ruta, así que no se ofrece.

La entrada MIDI es independiente: se elige aparte y puede ser otro aparato distinto de la salida. Con dos perfiles o más aparece un selector rápido en la cabecera; con uno solo, no estorba. Cambiar de perfil no reproduce un acorde de prueba automáticamente: para escucharlo usa **Comprobar sonido**. Un perfil nuevo empieza a −12 dB como precaución; el volumen físico sigue dependiendo de tu equipo.

**Detectar** realiza pruebas en silencio dentro de la ruta elegida. Sin una selección parte de WASAPI compartido. ASIO y el modo exclusivo requieren elección explícita. Los nombres deben coincidir exactamente y ser únicos. La detección no activa por sí sola el modo exclusivo ni cambia permanentemente el perfil. Comprueba los parámetros efectivos en **Ver diagnóstico**. El **modo de baja latencia** avisa si el motor alternativo sería más lento.

**Liberar salida** permite devolver el dispositivo sin salir de la aplicación. La ventana propietaria también intenta devolverlo al salir. Si el navegador desaparece, el servidor puede cerrar la ruta al vencer su autorización. La disponibilidad para un segundo cliente depende del controlador y de la ruta real. [Prueba opcional de coexistencia y cierre](docs/PHASE15.md#comprobación-física-pendiente).

Al cambiar de salida en el motor en vivo, Oído parte de la frecuencia anunciada por el dispositivo. Para una salida ASIO, **Detectar** prueba 44,1 y 48 kHz en ese mismo controlador y muestra el resultado de cada frecuencia. Una salida USB de frecuencia fija, como la del [Clavinova CLP-825](https://es.yamaha.com/es/musical-instruments/pianos/products/clavinova/clp-800-series/clp-825/specs.html), puede rechazar los 48 kHz del DAC anterior. Si eliges a mano una frecuencia que el controlador rechaza (PortAudio -9997), Oído vuelve a la última que estaba sonando y lo explica, en lugar de quedarse sin sonido. El búfer indicado en Oído es el tamaño de sus bloques de procesamiento. El panel del controlador ASIO puede determinar la latencia efectiva de la salida.

Los mensajes MIDI irrelevantes del piano (por ejemplo CC19, volumen o program change) se descartan y se cuentan, sin tumbar el motor. Latencia: [`docs/PHASE6.md`](docs/PHASE6.md); niveles y perfiles: [`docs/PHASE7.md`](docs/PHASE7.md).

### Volumen y margen

La ganancia se aplica **después** de la corrección y antes de la salida, sin tocar el preset, sin compresor ni limitador. Sin corrección, el valor inicial es **−3 dB**. Medidas reales con Pianoteq (ver `docs/PHASE7.md`): a 0 dB, acordes *ff* de 8–10 notas, octavas rápidas y graves *ff* con pedal superan 0 dBFS durante fracciones de milisegundo; a −3 dB ningún escenario plausible recorta. Si una corrección realza graves, baja la ganancia de ese perfil (en el equipo de referencia, −9 dB). Si te falta volumen, sube primero el volumen analógico del amplificador o DAC: la señal digital ya está cerca de su máximo. Las muestras recortadas se cuentan en el diagnóstico; si aparecen a menudo, baja unos dB.

El directo utiliza un estado completo de Pianoteq verificado y privado, independiente del preset predeterminado. **Mientras está activo, protege contra escritura las preferencias originales de Pianoteq.** Elige un perfil de muestras antes de abrir/editar otra instancia de Pianoteq o Cantabile; no se cierran programas ajenos. Al cambiar de perfil se cierra primero el motor propio anterior, sin sumar dos rutas. Cambiar solo la ganancia no reabre el audio.

El directo conserva la IR completa y adapta su frecuencia cuando la salida lo exige. Al elegir o subir una corrección en una salida cuya frecuencia decide Oído (ASIO o WASAPI exclusivo), el perfil pasa a la **frecuencia de la propia IR** (p. ej. 44,1 kHz) para aplicarla sin remuestrear; si la salida no la admite, se vuelve a la frecuencia que funcionaba y se avisa (la IR se remuestrea con precisión). En WASAPI compartido manda la frecuencia del mezclador de Windows: si no coincide, el análisis lo indica. El diagnóstico muestra la frecuencia de origen y si hubo remuestreo. Ante un fallo del host se aplican las reglas de sustitución de sonido descritas abajo. Empieza con volumen físico bajo al probar un dispositivo nuevo.

### Ver y comparar la corrección

Debajo de la corrección elegida, Ajustes dibuja **cuántos decibelios suma o resta en cada frecuencia**, con los Do marcados, y resume el cambio en la fundamental de cada Do, su frecuencia de muestreo y avisos útiles: realces de 6 dB o más (típicos de variantes «bass boost», que son un realce deliberado y no solo una corrección de sala), frecuencia distinta de la salida, IR mono o con un pico retrasado. El análisis lee el WAV tal cual, en el navegador.

**Comparar sin corrección (A/B)** (o la tecla **B** en Ajustes) quita la corrección al instante, sin reabrir el audio ni cambiar el perfil, con un fundido de unos milisegundos; se vuelve a aplicar al pulsar otra vez o al salir de Ajustes. Toca la misma nota grave en las dos posiciones para juzgarla de oído. Oído solo corrige lo que sale por su salida: si el piano también suena con su propio motor (*Local Control* en On), ese sonido llega sin corregir y se suma.

Si la salida es el propio piano digital y activas la monitorización, configura *Local Control Off* en el piano para no oír dos instrumentos; Oído no cambia ese ajuste automáticamente.

Si Pianoteq falla, se pausa la pregunta sin puntuarla y se intentan muestras **solo por la misma salida WASAPI identificada exactamente**, conservando ganancia e IR. Una salida ASIO no se asocia a otra del navegador por parecido: si no se puede respetar la ruta, se queda sin sonido y lo avisa, en lugar de sonar por otro aparato. Puedes elegir explícitamente una salida del navegador en el perfil de muestras. El standalone y el instrumento MIDI solo se activan al elegirlos; su volumen y encaminamiento propios no equivalen a los del host. La recuperación del directo se intenta en segundo plano; el retorno se hace al reanudar o entre preguntas.

**Ajustes → Ejercicios → Pausar automáticamente al perder el foco de la ventana** viene activado (también para perfiles ya existentes). Si pierdes el foco o minimizas Oído, se pausa la práctica; reanuda con `P` o el pedal central. La posición, las repeticiones, el cursor, el tempo, la tonalidad y las notas ya recibidas se conservan; si ya empezaste a tocar a tempo, al continuar obtendrás un ensayo sin calificar. Desactiva la opción para continuar en segundo plano, si el navegador y el sistema lo permiten. Muestras y Pianoteq en vivo conservan la voz y la cola exactas al pausar; Pianoteq como aplicación o un instrumento MIDI externo carecen de un transporte de pausa y pueden reatacar una nota que ya sonaba al reconstruir el tramo pendiente. Pausa manual, continuar, silenciar y terminar siguen siendo operaciones distintas. Si el piano se desconecta, se pausa la pregunta; una toma rítmica interrumpida no puntúa. Los mensajes de la cabecera distinguen problemas de MIDI, sonido y guardado.

**Configuración de referencia** del autor: perfil «Auriculares» (Pianoteq en vivo, ASIO, DAC USB, búfer 64, −3 dB, sin corrección) y perfil «Altavoces del piano» (Pianoteq en vivo, WASAPI exclusivo hacia la salida USB del Clavinova, IR de sala, −9 dB), ambos con el preset Shigeru Kawai SK-EX Warm original.

### Correcciones de sala

En Ajustes puedes añadir una IR WAV mono/estéreo, de hasta 10 s y 50 MB. Se comprueban formato, estructura y valores inválidos; no se sobrescribe otra IR con el mismo nombre. Las propias se guardan en `data\ir`; las originales permanecen en `public\ir`. Cada perfil elige su corrección (o ninguna) **tras seleccionar una salida explícita**. Cambiar manualmente de dispositivo o API retira la IR y lleva la ganancia a −12 dB o menos; cambiar de perfil recupera sus ajustes sin modificarlos. No se corrige la salida predeterminada móvil de Windows. Durante una transición se silencian las notas y las colas anteriores antes de configurar la nueva salida, IR y ganancia.

Si faltan etiquetas de audio, pulsa **Buscar**. El permiso de micrófono permite enumerar dispositivos; **la app no graba el micrófono**. No se abre esa petición automáticamente al cambiar de modo. Si un dispositivo no aparece, comprueba que Windows lo permite y que otro programa no ocupa su ASIO.

## Progreso y recuperación

El progreso se guarda localmente en `data\progress.json` mediante escritura temporal, sincronización y renombrado. Una única instancia puede escribir en cada directorio de datos. Cada ventana comprueba la revisión del contenido y la identidad del servidor antes de publicar. Mantén una sola ventana de práctica y revisa los avisos de guardado antes de cerrarla.

El formato **7** conserva el historial compatible y añade las condiciones de la tarea, exposiciones, comprobaciones, talleres y continuidad. El disco, el navegador y la restauración admiten también una representación compacta de las filas grandes (`rows-1`). El límite es 4 000 000 bytes. Ante un exceso permanente, exporta el borrador y conserva el archivo de disco. El programa detiene los reintentos automáticos de esa petición. No edites las filas compactadas a mano.

Se mantienen hasta 30 copias diarias en `data\backups` y se preservan originales al migrar. Si el archivo falta o está dañado y hay indicios de historial, se buscan copias válidas. Cuando no puede recuperarse el progreso con confianza, la aplicación arranca en recuperación y bloquea la práctica. Una versión futura detiene el rescate automático. Conserva tanto el original como las copias antes de intervenir.

En **Ajustes → Datos**, **Exportar progreso** descarga un JSON que puedes llevar a otro equipo. **Restaurar una copia** admite ese JSON o un `progress.json` de Oído y muestra ambos historiales antes de confirmar. La restauración recupera el historial, los niveles y las preferencias de práctica de la copia. Conserva los perfiles de audio y los ajustes MIDI del equipo actual. El historial anterior queda en `data\backups\antes-de-restaurar-….json`.

**Si hay un conflicto**, elige **Exportar copia local y cargar el servidor** en Ajustes. Guarda la descarga y pulsa **Seleccionar mi descarga**. La aplicación verifica localmente cada byte y comprueba que la ventana siga teniendo los mismos datos. Solo entonces puedes pulsar **Cargar el servidor**. Si cancelas, cambias el progreso o el archivo difiere, se conserva el borrador. Los dos historiales quedan separados. Para recuperar después el exportado utiliza **Restaurar una copia** y revisa la comparación antes de confirmar.

**Si el progreso supera el límite**, conserva primero la exportación completa. En **Restaurar una copia** puedes abrir un archivo de hasta 16 MB. Si solo pesaba demasiado por el formato de guardado, podrás descargar una copia compacta. Si aun así no cabe, se muestra una revisión local de solo lectura. En algunos casos se puede descargar una segunda copia reducida. Consulta la lista de datos que seguirán únicamente en el original antes de utilizarla. Para restaurar esa copia debes abrirla por separado. [Criterios de protección y reducción](docs/PHASE15.md#protecciones-que-no-deben-confundirse).

No borres el perfil dedicado de Edge mientras haya cambios pendientes. Las copias locales y diarias no sustituyen una copia de seguridad del disco.

Para probar una versión anterior usa otra copia del código y un directorio de datos independiente con una copia compatible. **No abras el formato 7 con una versión anterior.** Conserva juntos el índice de arreglos, la biblioteca y los registros de importación. Exportar el progreso no incluye estos archivos. Para proteger todo el conjunto usa la [copia privada](#copia-externa-y-recuperación).

**Progreso** permite examinar un ejercicio en sus condiciones. **Talleres recientes** presenta los resultados de la práctica breve por separado y permite volver a cada tarea. Los resultados sin ayuda, las repeticiones tras un intervalo y las familias nuevas aparecen diferenciados. Cuando el registro histórico no permite demostrar novedad, la comparación queda pendiente.

## Diagnóstico y límites de lo comprobado

En **Ajustes → Diagnóstico → Comprobar piano, pedales y sonido**, pulsa **Empezar / reiniciar**, toca y suelta tres notas y pisa y suelta cada pedal. Después, con el volumen físico bajo, pulsa **Enviar nota suave** y confirma por dónde la oyes. Por último, toca algo rápido y valora el retraso (*Inmediato*, *Ligero* o *Molesto*). Se guardan las últimas 10 valoraciones junto con la latencia digital, para afinar la configuración con tu experiencia real. Esta comprobación no puntúa, no graba, no modifica ajustes y se borra al salir.

**Ver diagnóstico** muestra motor, salida efectiva, estado del contexto de audio y versión de progreso. Incluye contadores y los últimos 20 mensajes recibidos de puertos MIDI reales: las simulaciones no incrementan esos contadores. Los tiempos son de recepción en el navegador, no de ataque acústico. Los registros habituales están en `data\server.log` y `data\server.log.err`.

**Antecedente de una versión anterior.** La ruta integrada Node → VST3 → IR → USB pasó una prueba aislada de **120 s**: pico digital Clavinova 0,0676948 y TOPPING 0; pánico silencioso, 20 cancelaciones sin perder la tecla viva, IR propia y bypass, y regreso al standalone TOPPING ASIO. Preferencias originales y progreso real quedaron byte a byte iguales. Se volvió a abrir el acceso directo cotidiano y se comprobó que el servidor y **todo** su árbol de audio terminaban automáticamente al cerrar la ventana. La actualización normal del formato conserva el original en backups.

En esos 120 s no hubo underruns notificados ni excesos del presupuesto de bloque; en un ensayo anterior de 30 s hubo un exceso y ningún underrun notificado. El host Python no garantiza tiempo real duro. Sus tiempos, el medidor de endpoint y el búfer ASIO de 64 muestras (1,45 ms) **no miden latencia audible completa**. No se han validado pulsaciones físicas, escucha acústica ni eficacia de aprendizaje durante semanas. El protocolo y las medidas completas están en [`docs/PHASE3.md`](docs/PHASE3.md).

## Desarrollo y mantenimiento

Requisitos de ejecución: Windows, Node.js ≥18, Edge y los recursos locales existentes. No hay compilación ni dependencias npm. Pianoteq es opcional para los ejercicios, aunque necesario para el sonido modelado. El directo corregido usa Python 3.12 y el entorno **ya instalado** `tools\live-env`, con versiones fijadas en `tools\live-requirements.txt`; no se actualizan automáticamente (si el diagnóstico dice que falta `python-rtmidi`, instala los requisitos como se indica abajo).

```powershell
Set-Location "$HOME\src\oido"
npm start
npm test
python test\e2e.py
```

`npm start` no tiene autoapagado; usa el acceso directo para el uso diario. `npm test` ejecuta regresiones musicales, persistencia, HTTP, estrés y perfiles sencillos de alumnos simulados. El E2E usa Edge real, pero respuestas/pedales/desconexiones simulados y un servidor con archivos temporales; **no toca tu progreso**. Sus capturas están en `test\out`. Python necesita `playwright` (`pip install playwright numpy` y `playwright install msedge` en un equipo nuevo); `--url` solo debe apuntar a un servidor de pruebas aislado. En un clon limpio `npm test` y las baterías de Edge funcionan sin archivos privados: si faltan las muestras o la IR, usan el piano sintético y una IR sintética generada en una carpeta temporal (`--synthetic-assets` lo fuerza). Las pruebas de hardware, render, presets y del host completo requieren recursos adicionales del equipo. Las pruebas nuevas de la [fase 15](docs/PHASE15.md) separan los ensayos sintéticos de esas verificaciones físicas.

```powershell
# Piezas, niveles, prueba de nivel, aplicación musical, Progreso, accesibilidad y memoria.
python test\e2e_pieces.py
# Canciones: biblioteca local, a mi ritmo, con ritmo y anacrusa, una mano con la otra sonando, secciones, pausa y desplazamiento.
python test\e2e_songs.py
# Recuperación del motor en vivo al apagar y encender el piano (protocolo simulado, sin sonido).
python test\e2e_recovery.py
# Catálogo, licencia, cambio rápido y recuperación de presets con Pianoteq real (instancia privada).
node tools\preset-check.mjs
# Comparación reproducible inicial / diferida / pieza inédita a partir de un progress.json.
node tools\learning-report.mjs data\progress.json
```

```powershell
# Introduce defectos deliberados en copias temporales y comprueba que las regresiones los detectan.
node tools\mutation-check.mjs
# Miles de eventos y monitorización en Web Audio real; progreso/perfil aislados.
python test\soak.py
```

El estrés acelerado no equivale a una sesión de varias horas. Las comprobaciones de memoria distinguen el heap JavaScript del resto del navegador. La comunicación HTTP comprueba Host, origen y solicitudes entre sitios; la interfaz prohíbe scripts externos, evaluación dinámica y enmarcado. Esto no autentica otros programas locales que ya tengan acceso al equipo.

Pruebas opcionales con software/hardware real:

```powershell
# Requiere Oído en :8765; mata una vez su Pianoteq privado y comprueba la recuperación.
python test\hardware.py
# Renderiza solo Do4 en una biblioteca temporal; prueba también un render fallido.
python test\rendering.py
# DSP y modelo Pianoteq real, sin abrir dispositivo de salida.
tools\live-env\Scripts\python.exe test\live-dsp.py
tools\live-env\Scripts\python.exe tools\live-probe.py
# Ruta integrada real, con Oído cerrado y sin otras pruebas sonoras.
tools\live-env\Scripts\python.exe test\live-integration.py --seconds 120
```

El último comando usa progreso temporal y conserva el real. Si el piano no está disponible, no acredita USB; `--allow-missing-piano` solo permite comprobar el rechazo y la recuperación sin presentar esa prueba como salida exitosa. Puedes usar `--output test\out\mi-medición.json` para preservar un informe previo.

Para reconstruir **solo si falta** el entorno: `py -3.12 -m venv tools\live-env` y `tools\live-env\Scripts\python.exe -m pip install -r tools\live-requirements.txt` (el mismo `pip install -r` añade lo que falte a un entorno existente). El estado Warm privado está en `%LOCALAPPDATA%\Oido\runtime\live-warm`; no se incluye en Git porque puede contener licencias. Si falta o se actualiza Pianoteq, consulta [`tools/live-README.md`](tools/live-README.md) para verificar/recrear el snapshot. El bootstrap sin snapshot necesita el default Warm original disponible; no lo cambia automáticamente ni ignora un estado incompatible.

La prueba de render requiere `mido`, `numpy` y `soundfile`, ya instalados. Para regenerar las 88 muestras, cierra Oído y ejecuta `python tools\render_samples.py`. Se usa una copia privada de preferencias en modo solo lectura; se valida toda la biblioteca antes de sustituirla y se conserva la anterior como `.backup-…`. Los WAV y preferencias temporales se eliminan.

La lógica musical, el modelo de datos, la persistencia y la programación MIDI están separados de la interfaz. `public\js\exercises.js` define la interfaz para nuevos ejercicios; `musical.js` contiene lectura/ritmo de una pregunta, `pieces.js` genera las piezas originales, `score.js` y `notation.js` las graban, `performance.js` alinea y puntúa una interpretación, `piece-session.js` conduce estudio/tempo y `apply.js` el recorrido de aplicación. La fuente musical local Bravura está distribuida sin modificaciones bajo SIL OFL, junto a su licencia en `public\fonts`; no se descarga al practicar.

## Licencia

El código propio de Oído se publica bajo la [licencia MIT](LICENSE). Bravura conserva su licencia SIL OFL 1.1. Pianoteq es software propietario de Modartt y **no** se incluye: tampoco sus muestras renderizadas, presets, preferencias ni estados. Las dependencias opcionales de Python (`pedalboard`, GPL-3.0; `sounddevice`, `soundfile`, `numpy`) se instalan desde PyPI y no se redistribuyen. Detalle en [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Copia externa y recuperación

El repositorio público [github.com/Tallulah88/oido](https://github.com/Tallulah88/oido) contiene el código, las pruebas, la documentación y todo el historial de desarrollo. **No contiene** (por privacidad, tamaño o licencia):

| Elemento | Ubicación | Cómo recuperarlo |
|---|---|---|
| Progreso y copias diarias | `data\progress.json`, `data\backups` | **Ajustes → Datos → Restaurar una copia** con un JSON propio |
| Biblioteca, índice y operaciones de importación | `data\songs` y los demás archivos privados de `data` | Recuperar el conjunto desde la misma copia privada |
| IR propias y originales | `data\ir`, `public\ir` | Copia privada o nueva medición REW |
| Muestras renderizadas | `public\samples` | Copia privada o `python tools\render_samples.py` |
| Pianoteq, licencia e instrumento | `C:\Program Files\Modartt`, `%APPDATA%\Modartt` | Reinstalar y activar desde la cuenta de Modartt |
| Estado Warm privado | `%LOCALAPPDATA%\Oido\runtime\live-warm` | Recrearlo según `tools/live-README.md` |
| Entorno Python del directo | `tools\live-env` | `py -3.12 -m venv tools\live-env` + `tools\live-requirements.txt` |
| Perfil de Edge y acceso directo | `%LOCALAPPDATA%\Oido\edge-profile`, Escritorio | Se recrean; el acceso directo apunta a `Oido.vbs` |

**Antes de copiar**, exporta lo pendiente en el navegador, cierra las ventanas de esa instalación y espera a que se detenga su servidor. Ejecuta el script desde la copia de Oído que contiene los archivos que quieres proteger. Un repositorio de desarrollo separado puede tener datos distintos. Guarda el ZIP en un destino privado fuera del programa. La copia contiene datos personales y no está cifrada por Oído.

```powershell
powershell -ExecutionPolicy Bypass -File tools\backup-private.ps1 -Destination D:\Copias\Oido
# Sustituye el ejemplo por la ruta exacta del archivo creado.
powershell -ExecutionPolicy Bypass -File tools\backup-private.ps1 -Verify "D:\Copias\Oido\archivo.zip"
powershell -ExecutionPolicy Bypass -File tools\backup-private.ps1 -Verify "D:\Copias\Oido\archivo.zip" -ExtractTo "D:\Recuperacion\Oido-nuevo"
```

El script verifica tamaños y SHA-256 con un manifiesto. `-IncludeLicensed` incluye el estado privado de Pianoteq si existe. Puede contener información de activación. Los ZIP antiguos sin manifiesto solo ofrecen inventario. Usa siempre un directorio nuevo. Comprueba la versión, el inventario y los totales en una segunda copia aislada de la extracción con código compatible. Guarda intactos la extracción verificada y los originales. El perfil de Edge, sus borradores, las aplicaciones y el entorno de Python requieren tratamiento aparte.

Consulta [`docs/PHASE5.md`](docs/PHASE5.md) para la consolidación y el protocolo físico actual. [`docs/PHASE4.md`](docs/PHASE4.md) documenta la ampliación musical; [`docs/DECISIONS.md`](docs/DECISIONS.md) y [`docs/PHASE3.md`](docs/PHASE3.md), las decisiones de sonido. `AGENTS.md` orienta la continuación.
