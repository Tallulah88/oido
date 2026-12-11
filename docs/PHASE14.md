# Fase 14 — Canciones: repertorio por niveles, a mi ritmo o con ritmo

Partida: `6aa20f2`. Petición: aprender y practicar canciones populares de dominio público por niveles, en dos modalidades (con ritmo, a distintos tempos; y sin exigencias temporales, esperando a cada nota o acorde), con prioridad para las tres canciones del «Concierto Avanzado de Navidad» de Musihacks.

## 1. Por qué un ejercicio nuevo que reutiliza las piezas

Oído ya tenía casi todo lo necesario en la lectura a dos manos: el compilador y grabador de partituras (`score.js`), el seguidor del modo estudio (la nota espera a la correcta), la lectura a tempo con claqueta y la corrección por alturas, ritmo y continuidad (`performance.js`), la práctica de un compás aislado y la escucha del modelo (`piece-session.js`). Lo que faltaba era **contenido fijo y largo** (las piezas eran generadas, de 4–8 compases) y las herramientas típicas de aprender una canción concreta.

Por eso «Canciones» es un ejercicio más de Inicio (`public/js/songs.js`) que entrega piezas al mismo motor, en lugar de un modo aparte. Ventajas: misma interacción con el piano, pedales, pausa, informes y estadísticas; cualquier mejora del motor beneficia a ambos.

## 2. Qué se añadió al motor

- **Anacrusa** (`pickup`): el compás incompleto inicial se numera 0, como en la partitura; la claqueta cuenta hasta el pulso donde empiezas y la alineación del ritmo la tiene en cuenta.
- **Calderones** (`^`): alargan el pulso escrito; en estudio no importan, a tempo el metrónomo calla y el ritmo no penaliza esa espera.
- **Ligaduras** (`~`) y **digitaciones** (`/3`, `/531`) grabadas sobre la nota.
- **Cifrado** de acordes encima del pentagrama (`C | G7 | C G7@3`), con inversiones (`C/G`, `/B`).
- **Extracción de compases y manos** conservando numeración, armadura y alteraciones (`barExtract`, `handPiece`), para practicar secciones o una sola mano.
- **Acompañamiento**: al practicar una mano, la otra puede sonar a tempo; también en «Escuchar modelo».
- **Partitura desplazable**: en canciones largas la partitura vive en un cuadro con desplazamiento que sigue el cursor en estudio y el pulso a tempo.
- **Pausa en estudio** conserva el progreso (antes reiniciaba la pieza).

## 3. Experiencia

La ficha de Inicio tiene: canción (agrupada por niveles), modalidad, tempo (50–125 % del recomendado), manos, sección, metrónomo y «la otra mano suena». Muestra tonalidad, compás, número de compases, créditos, el consejo de la canción y tu mejor resultado (intentos y el tempo más alto al que la tocaste entera limpia con las dos manos).

El informe propone **un solo paso siguiente** como acción principal:

- Si fallaste: practicar el compás con más problemas (fuera de la puntuación) o repetir; a tempo, también «Más despacio».
- Si salió: la siguiente sección; si era la canción entera, subir el tempo; en estudio, «Probar con ritmo».

Este orden sigue lo que la literatura sobre práctica deliberada en piano recomienda y ya se aplicaba en Oído (ver `docs/RESEARCH.md`): trabajar por secciones y manos separadas, aislar el pasaje que falla, empezar despacio y subir el tempo de forma gradual solo tras una ejecución correcta, y no repetir de principio a fin una pieza con errores.

Las canciones **no** tienen subida automática de nivel: el nivel lo elige el alumno según la canción. Las sesiones cuentan intentos y se registran en el progreso como el resto de ejercicios (contexto = modalidad + mano).

## 4. Catálogo y derechos

Doce canciones incluidas, todas melodías de dominio público, con arreglos propios y sencillos escritos para Oído:

| Nivel | Canciones |
|---|---|
| 1 · Iniciación (derecha) | Himno de la alegría, Estrellita, Fray Santiago, Au clair de la lune |
| 2 · Dos manos, bajos sencillos | Himno de la alegría a dos manos, Jingle Bells, Cumpleaños feliz, When the Saints Go Marching In, We Wish You a Merry Christmas (fácil) |
| 3 · Acompañamiento con acordes | Amazing Grace, Noche de paz |
| 4 · Avanzado | Minueto en Sol (Petzold) |

Los arreglos del PDF de Musihacks son obra protegida de terceros: **no se publican en el repositorio**. Para ello existe la **biblioteca local** `data/songs/*.json` (ignorada por Git), servida por `GET /api/songs`: el servidor lee hasta 300 archivos de ≤512 KB, quita el BOM y devuelve cada error por archivo; el navegador valida cada canción con mensajes en español que nombran el campo o el compás. Las tres canciones de Navidad se transcribieron a esa carpeta de la instalación local:

- *Noche de paz* (Do, 3/4, ♩=75, 25 compases, nivel 3): bajo + acorde con séptimas, Sol♯ disminuido, La menor y Fa♯ semidisminuido; calderones en 20 y 25. La revisión posterior confirmó por las líneas y barras del PDF que el compás 25 ocupa un sistema corto propio. La línea del *rallentando* cubre los compases 23–24 y no continúa en el último sistema.
- *We Wish You a Merry Christmas* (Do, 3/4, ♩=160, anacrusa + 16 compases, nivel 3): vals con dominantes secundarias.
- *Jingle Bells* (Do, 4/4, ♩=200, 48 compases, nivel 4): repeticiones escritas seguidas (A A B A A), con la izquierda de las dos primeras A a su altura real (8va). **Desviación**: el último compás del PDF usa cabezas de nota en rombo de significado ambiguo; se transcribe como redonda con calderón en ambas manos.

El formato está documentado en el README («Tus propias canciones»).

## 5. Validación

- `npm test`: 143 pruebas, incluidas `test/songs.test.mjs` (catálogo válido, secciones, manos, validación con mensajes, biblioteca con ids estables y errores no fatales, interpretación simulada de una canción con anacrusa) y una prueba HTTP de `/api/songs` con archivos válidos, JSON roto, compás que no suma y archivos ajenos.
- `test/e2e_songs.py` en Edge real con MIDI simulado: ficha con biblioteca y archivo erróneo; estudio que espera 3 s sin hacer nada y continúa; «Probar con ritmo»; anacrusa a 70 % con metrónomo (100 % en alturas, ritmo y continuidad) y «Subir tempo»; mano izquierda con la derecha sonando en una sección y «Siguiente sección»; canción de 32 compases que se desplaza siguiendo el cursor, pausa/continuar sin perder el sitio, y la misma a 125 % siguiendo el pulso; capturas en tema claro y oscuro a 1280 y 400 px sin desbordamiento horizontal.
- Las baterías E2E existentes (`e2e.py`, `e2e_pieces.py`, `e2e_recovery.py`) siguen pasando.

## 6. Límites conocidos

- Las melodías y digitaciones de los arreglos propios están escritas de memoria y revisadas a mano; puede haber alguna digitación discutible.
- Se puntúan ataques y alturas, no duraciones, dinámica ni pedal (igual que en la lectura).
- En esta fase no se codificaron ralentizaciones escritas (*rall.*). El formato actual admite cambios metronómicos y pasajes expresivos explícitos (véase el README); eso no implica que las ediciones de esta fase los tengan anotados.

## 8. Seguimiento visual y pausa/reanudación

Las cabezas de una cadena de prolongación avanzan por separado en **Escuchar modelo** y en las tomas a tempo, también en acordes parciales y ligaduras entre pentagramas. «A mi ritmo» no recibe un reloj artificial: la cadena muestra qué figuras pertenecen a la tecla sostenida y completa el progreso al avanzar el alumno. El arco de fraseo sigue siendo independiente. La tecla física y CC64 se distinguen en la señal visual; ninguna liberación ni pedal cambia la nota obtenida.

Ajustes añade **Pausar automáticamente al perder el foco de la ventana**, activado para progreso antiguo. Pausar/continuar conserva eventos, cursor y take. WebAudio suspende su reloj; LiveEngine conserva el VST y su cola con la Timeline de sample clock, también con ASIO/WASAPI. En Pianoteq standalone o MIDI externo, que no exponen pausa de voz, Oído recompone solo el tramo pendiente y puede reatacar una nota que estaba sonando; no reinicia la pieza. La ruta física no se abrió: el host disponible no expone ASIO y la única salida WASAPI no coincide con la ruta configurada.

## 7. Ampliación: seis piezas de MuseScore (biblioteca local)

Seis arreglos de piano descargados de MuseScore (PDF + MIDI) se transcribieron a `data/songs` de la instalación. Como son arreglos de terceros, **no se publican**. Para leerlos hizo falta ampliar el motor de partituras (`score.js`) con:

- cambios de compás y de tonalidad;
- tresillos y fusas;
- ligaduras por nota dentro de un acorde;
- segunda voz por pentagrama;
- cambios de clave y líneas 8va/8vb.

| Pieza | Tonalidad, compás, ♩ | Compases | Nivel |
|---|---|---|---|
| *never leave you alone* (Kajiura) | Do, 3/4, 100 | 32 | 3 |
| *Desiderium* (Kajiura) | Re con modulaciones, 3/4, 172 | 66 | 3 |
| *Wet Hands* (C418) | La, 4/4, 74 | 26 | 3 |
| *Inevitabilis* (Kajiura, arr. P. Kelley) | Sol, 3/4, 60 al inicio (antes configurado a 72) | 35 | 3 |
| *Quamobrem* (Kajiura) | Re, 4/4 con un 5/4, 70 | anacrusa + 22 | 4 |
| *Amica Carae Meae* (Kajiura) | Mi♭, 4/4, 76 | 26 | 3 |

### Cómo se verificaron

- **Contra el MIDI exportado de la misma partitura:** se compararon alturas y pulsos, descontando los compases extra de los calderones. Una auditoría posterior de las copias instaladas encontró discrepancias al volver a comparar los ataques: no debe tomarse el resultado inicial como garantía de igualdad.
- **Contra el PDF, donde manda:** la revisión original dio prioridad a lo escrito cuando difería del MIDI. Una auditoría posterior con reconocimiento óptico local aportó una segunda referencia de alturas y posiciones, no una certificación de toda la notación. En *Amica Carae Meae* coinciden los ataques del piano al excluir el violín y descontar un compás sin ataques del MIDI. Eso no resuelve todas las diferencias de *Inevitabilis*, ni el desacuerdo entre el lector óptico y el MIDI en *Quamobrem*. No sustituir la partitura por ninguna de estas referencias automáticas sin comprobar los compases discrepantes.
- **Tempo inicial:** la lectura de la cabecera de *Inevitabilis* mediante OCR de texto local concuerda con los 60 pulsos/min del comienzo del MIDI. Tanto esa cabecera como la de *Amica Carae Meae* indican rubato. Las indicaciones de cabecera se muestran sin convertir los cambios del MIDI en marcas obligatorias ni asignar un alcance sin verificar.
- **En Edge real con MIDI simulado:** cada pieza se tocó completa a mi ritmo, y tres de ellas (*Wet Hands*, *Quamobrem* y *Amica*) también con ritmo al 100 %. Todas resultaron superadas, sin errores de consola.

### Omisiones

No se representan:

- las notas de adorno;
- el staccato;
- los arpegios;
- la dinámica;
- el *rubato* y los cambios de tempo.

Tampoco se incluye la parte de violín de *Amica*, solo el piano. En *Wet Hands* (compás 17) se simplificó un desplazamiento de semifusa.

### Mejoras de grabado halladas al dibujarlas

- Lo que queda por encima del primer sistema (líneas 8va, notas agudas, cifrados) ya no se recorta.
- Un silencio común a las dos voces se dibuja una sola vez, centrado.
