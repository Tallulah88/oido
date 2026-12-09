# Importar partituras a Oído

## Desde Canciones

Si ya tienes un lote preparado, coloca su manifiesto `lote-nombre.json` en la carpeta `data` de Oído y usa **Cargar un lote preparado → Cargar lote**. El archivo `lote-pendientes-oido.json`, si está presente, se carga al abrir el panel. Volver a cargar el mismo lote no duplica las piezas que no hayan cambiado. Las rutas relativas se resuelven desde `data`; las absolutas deben apuntar a archivos locales. Puedes seleccionar hasta 50 páginas por pieza; si omites `pages`, se prepara el PDF completo hasta ese límite. Cargar el lote solo lee el manifiesto: los archivos musicales no se abren hasta que pulses **Convertir lote**. Las piezas canceladas se reanudan individualmente con **Reintentar**.

**Si una pieza falla:** abre **Ver error** para consultar la etapa, ampliar el PDF y, si se exportó MusicXML, inspeccionar las figuras reconocidas hasta el compás bloqueado. Oído abre la página correspondiente cuando la exportación permite asociarla sin ambigüedad. Corrige la cabecera solo si la has cotejado (compás inicial, armadura, anacrusa o tempo); el reintento usa el MusicXML ya exportado, si existe. Si falló la detección de pentagramas, puedes volver a reconocer el PDF a 250, 300 o 400 ppp. Si la página se ve tenue, prueba **Reconocimiento de PDF → Ajustar contraste**; solo rasteriza las páginas con un fallo identificado (o las seleccionadas si el informe no identifica ninguna). La comparación sigue mostrando el PDF original y la aprobación sigue siendo obligatoria. **Reintentar solo fallidas** deja intactos los borradores y las piezas instaladas. Cada intento conserva sus propios archivos y avisos localmente.

**Qué esperar del contraste:** ayuda si las líneas son demasiado tenues, pero no corrige pentagramas recortados, maquetaciones difíciles ni figuras mal reconocidas. Una prueba reproducible (`test/omr_contrast_probe.py`) usa un minueto de dominio público dividido en dos páginas. Una versión con la segunda página degradada pasó de no detectar líneas a exportar los 32 compases, con las mismas alturas, duraciones, voces y pentagramas que el escaneo limpio de control. Aun así, el escaneo limpio difería de la exportación vectorial en un compás y en el número de dinámicas reconocidas. Por eso el PDF sin rasterizar sigue siendo la primera opción.

Si ya tienes un borrador de PDF, **Volver a interpretar el MusicXML → Crear otra revisión** aplica la versión actual del importador a la exportación conservada, sin volver a reconocer el PDF. El borrador anterior y sus ediciones quedan intactos. La copia parte del reconocimiento original y requiere su propio cotejo antes de instalarla.

Si aparece **Corregir compás**, puedes retocar las notas, silencios, acordes y duraciones de cada voz mostrada. Cada voz debe sumar exactamente la duración escrita; Oído no añade figuras para completar el compás. Guarda la corrección y reintenta para validar la pieza completa. Puedes salir del panel entre ambos pasos. El editor se ofrece solo cuando la duración global no cuadra y se pueden recuperar las voces, sin ligaduras de prolongación ni cambios internos de clave o tempo en el compás. Los intentos antiguos necesitan un reintento para generar este diagnóstico. Las correcciones no se aplican a un nuevo reconocimiento ni cambian el MusicXML original.

Un compás posterior al inicial puede ser legítimamente más corto sin cambiar la métrica impresa. Si el MusicXML lo marca como implícito y todas las voces reconocidas llegan al mismo final, Oído conserva la duración y señala el compás para cotejo. Si no está marcado, sigue siendo un error hasta comparar con el original. **Confirmar compás parcial** permite conservar la duración reconocida solo si se verifica en el PDF; no se debe usar para suplir una figura omitida. La anacrusa inicial se confirma por separado en la cabecera.

1. Abre **Importar partituras** y elige uno o varios PDF, MusicXML (`.xml`, `.musicxml`) o MusicXML comprimidos (`.mxl`). En PDF, recorre las miniaturas y marca **Incluir esta página**. Los números son las posiciones físicas del PDF, no los impresos.
2. Escribe el título y, si quieres, los créditos o el tempo de estudio. Pulsa **Guardar pieza en el lote**. **Convertir lote** usa **Copisteria** provisionalmente para los PDF: una pasada local por las páginas elegidas, sin combinar motores. El progreso solo cuenta las piezas principales. Puedes cerrar el panel, cancelar una pieza o reintentar.
3. En **Revisar**, compara el PDF con el resultado, o consulta las notas del compás original de MusicXML. Si el borrador es válido, elige desde qué compás ver y escuchar hasta cuatro compases. Los **avisos** indican qué debes cotejar o qué no se trasladó. Si el resultado aún no es apto para practicar, abre el borrador para corregir lo que se pudo recuperar. Puedes ajustar la cabecera, corregir alturas y reconstruir ciertos compases en Oído; no todas las inconsistencias admiten todavía edición gráfica.
4. Pulsa una nota, un acorde o un silencio del resultado para seleccionarlo en **Figuras del compás**. También puedes elegir una voz y una figura con el teclado. El editor permite cambiar alturas, alteraciones, figuras y puntillos, convertir notas en silencios, insertar o quitar figuras y deshacer o rehacer las operaciones del compás en curso. **Tomar altura del piano MIDI** prepara la primera altura sin aplicar el cambio: coteja si se escribe con bemol o sostenido. En un borrador revisable, las figuras aplicadas se guardan automáticamente incluso si el compás todavía no cuadra. Espera la confirmación de guardado antes de salir. Al reabrir, retoma la edición en **Figuras del compás**: la partitura conserva la última versión válida y no se puede instalar hasta resolver el error. Para cambiar título, tempo o armadura, usa **Corregir título, tempo, notas o silencios** y **Guardar borrador**.
5. En la figura seleccionada, abre **Articulación, arpegio y adorno** para añadir, sustituir o quitar acentos, staccato o tenuto, arpegios de acorde, mordentes o apoyaturas. Los adornos de una nota requieren que cotejes e indiques la altura auxiliar. **Mover a la otra voz** aparece cuando existe un silencio sin calderón, de igual duración y posición, en la otra voz del mismo pentagrama. Intercambia la figura y el silencio, sin desplazar otras notas.
6. En **Claves, compases, armaduras y repeticiones** puedes cambiar las claves iniciales, la métrica inicial y los cambios de métrica o armadura por compás. Puedes añadir, quitar o ajustar tramos de repetición simple y su número de pasadas. Oído comprueba las duraciones y no admite tramos solapados, casillas ni saltos en este editor. Pulsa **Comprobar cambios** para ver y escuchar el resultado y **Guardar borrador** para conservarlo.
7. La validación estructural no comprueba la fidelidad musical. Recorre también los compases sin avisos. Marca la confirmación solo después de cotejar el resultado y pulsa **Añadir a la biblioteca**. Aparece en **Canciones** sin reiniciar.

El servidor de Oído solo escucha en este equipo. Guarda las copias de los originales, el lote, las conversiones y sus informes en `data\imports\gui\`, y las canciones aprobadas en `data\songs\`; ambos directorios quedan fuera de Git. Los motores se ejecutan en el ordenador: Oído no envía los documentos a un servicio externo.

En **Original**, pulsa **Seleccionar zona** y arrastra sobre la página para ampliar un fragmento. **Ver parte superior** muestra el tercio superior sin tener que arrastrar; sirve para localizar indicaciones de cabecera como el tempo. **Ver página completa** restaura la vista y el zoom. Estos recortes muestran el PDF original intacto: Oído no presume haber localizado un símbolo específico.

Si la conversión se detiene en un compás, **Compás reconocido** permite consultar lo que exportó el motor antes y después del error. Los compases posteriores figuran como **no validado**: son una vista de la lectura, no un resultado apto para instalar.

En la revisión, una nota fuera del teclado se marca en el pentagrama de trabajo. Elige **Incidencia** o selecciona directamente la figura, corrige la altura con los controles o el piano MIDI y pulsa **Guardar altura**. Oído comprueba la partitura de nuevo sin ejecutar el motor ni modificar su MusicXML. Puedes seguir en otro compás aunque queden incidencias. En una lectura PDF por páginas, el selector muestra el compás de Oído y la página y numeración del archivo: no son el mismo número.

En las lecturas nuevas compatibles de Copisteria, Oído conserva la caja del símbolo que originó cada figura exportada y la señala al seleccionar la figura en el borrador. La caja identifica la evidencia de la lectura, no confirma que su altura o duración sean correctas. Los informes antiguos, las figuras generadas sin símbolo y las exportaciones sin un vínculo fiable muestran la página sin atribuir una caja aproximada a una nota. Las zonas de reinterpretación del detector siguen disponibles por separado.

**Escuchar compás reconocido** reproduce las notas con altura y duración utilizables, incluso si la partitura aún no se puede instalar. Es una escucha provisional, no una verificación: señala cuando hay figuras que no puede reproducir y usa el tempo indicado para la revisión, o 80 BPM si no se indicó uno. Si el compás admite reparación de voces o confirmación de su duración, sus controles aparecen junto a las figuras del compás seleccionado.

Si una nota o un silencio coincide con una figura editable del compás, puedes seleccionarlo directamente en el pentagrama de trabajo para abrir los controles de duración, notas, silencios y voces. Las ediciones se guardan automáticamente como borrador local, aunque falten figuras o la duración aún no cuadre. Puedes cerrar la revisión y retomarla. Para aplicar ese borrador, confirma que cotejaste todas las voces y pulsa **Guardar corrección del compás**. **Descartar borrador del compás** vuelve a las últimas figuras confirmadas o, si no las hay, a las reconocidas.

Oído importa y dibuja las casillas contiguas de primera y segunda vez cuando puede vincularlas sin ambigüedad a una repetición de dos pasadas. La escucha toca el tramo común y la primera casilla, repite solo el tramo común y continúa por la segunda. La práctica guiada conserva una pasada por compás escrito. Los saltos complejos y barras de vuelta inesperadas requieren cotejo.

Para cotejar el resultado de otro motor, carga el MusicXML y su PDF original, elige el MusicXML como archivo de entrada y usa **Adjuntar PDF original para cotejar el MusicXML** antes de guardar la pieza en el lote. Oído conserva ambos archivos en local, pero solo convierte el MusicXML; en el PDF adjunto eliges la página manualmente. La **Indicación de tempo inicial** es el texto impreso, como «Allegro»; **Tempo (BPM)** controla la velocidad. No deduzcas un BPM exacto de una palabra si el PDF no trae metrónomo.

**Preparación inicial en otro equipo.** Oído usa un Python local (3.10 o posterior). En Windows, prepara `%LOCALAPPDATA%\Oido\import-env`, o indica el ejecutable Python con `OIDO_IMPORT_PYTHON`. Para páginas PDF, instala `pypdf`, `pypdfium2` y `Pillow` en ese entorno y prepara [Copisteria](https://github.com/kobimusic/copisteria) y sus pesos locales en `omr-lab` según el apartado de comparación. [Audiveris](https://github.com/Audiveris/audiveris/releases) se usa en la comparación y en los comandos históricos; se instala en `PATH` o `%LOCALAPPDATA%\Oido\tools\Audiveris`. Los MusicXML no requieren un motor de reconocimiento.

## Alternativa de línea de comandos

Los comandos siguientes siguen disponibles para diagnóstico o automatización. Ejecútalos desde la carpeta de instalación de Oído.

## 1. Preparar un borrador

Necesitas Node.js y Python 3.10 o posterior. Para PDF, instala [Audiveris](https://github.com/Audiveris/audiveris/releases) y `pypdf` (`py -m pip install pypdf`). Audiveris se ejecuta localmente según su [documentación oficial](https://audiveris.github.io/audiveris/_pages/guides/advanced/cli/). Si tu instalación tiene versiones con y sin consola, la de consola permite conservar el registro. Para reconocer indicaciones de texto, configura también los idiomas OCR que necesites dentro de Audiveris.

```powershell
Set-Location "$env:LOCALAPPDATA\Programs\Oido"
py .\tools\import-score.py draft 'C:\ruta\partitura.pdf' --pages '8,10-12' --title 'Mi partitura' --audiveris 'C:\ruta\Audiveris.exe'
```

`--pages` usa posiciones **físicas** del PDF, desde 1, no la numeración impresa. Omítelo para procesar todas. Si Audiveris ya está en `PATH` o está preparado en `%LOCALAPPDATA%\Oido\tools\Audiveris`, no necesitas `--audiveris`. Si ya tienes MusicXML (`.musicxml`, `.xml` o `.mxl`) no necesitas instalar Audiveris ni `pypdf`:

```powershell
py .\tools\import-score.py draft 'C:\ruta\partitura-corregida.mxl' --title 'Mi partitura'
```

Si hay varias partes, el informe enumera sus identificadores. Usa `--part P1` (o el identificador correcto) después de confirmar cuál es la parte de piano. `--meter 3` indica `3/4` si no se reconoció el compás inicial; `--key G` indica la armadura si falta, y `--pickup 1/2` confirma una anacrusa de media negra si el MusicXML no la marca. Da esos valores solo después de cotejarlos con la partitura. `--tempo 80` fija un tempo de estudio inicial; no cambia los tempos escritos posteriores.

## 2. Cotejar y corregir

El comando da la ruta a una carpeta única dentro de `data\imports\`, excluida de Git. Contiene:

- `borrador.json` cuando la conversión llega al formato interno. No aparecerá aún en Canciones.
- `revision.json`, con el compás MusicXML y su número en Oído, avisos y, si se pudo recuperar, el fragmento que requiere revisión. Un error estructural detiene la conversión en el primer compás afectado. Si Audiveris no exporta o exporta varias partituras, consulta su registro y abre el proyecto `.omr`.
- El PDF de páginas seleccionadas, el proyecto y registro de Audiveris y el MusicXML exportado, o una copia del MusicXML de entrada.

Comprueba el número de compases, notas, alteraciones, manos, duraciones y repeticiones contra el PDF. **«Válido» significa que Oído entiende el JSON, no que Audiveris haya leído bien la partitura.** Si faltan compases o hay notas mal reconocidas, abre el `.omr` en Audiveris o corrige el MusicXML en un editor de partituras y vuelve a ejecutar `draft` con el archivo corregido. Para ajustes puntuales también puedes editar `borrador.json` siguiendo el [formato de canción](../README.md#formato-de-canción-local).

Audiveris no instala idiomas de reconocimiento de texto por defecto. Si el informe indica que falta `eng` u otro idioma, instálalo en **Tools → Languages** de Audiveris (consulta su [documentación de OCR](https://audiveris.github.io/audiveris/_pages/guides/main/languages/)). Vuelve a reconocer el PDF: reinterpretar el MusicXML no recupera texto que el reconocimiento anterior no exportó. En una prueba con el minueto público de Mutopia, activar `eng` recuperó el título y las atribuciones impresas. Los 32 compases y los 245 registros de notas, silencios y movimientos del cursor conservaron las mismas alturas, duraciones, voces y pentagramas; eso no demuestra que OCR resuelva omisiones de tempo, símbolos musicales ni fallos de detección de sistemas en otros PDF.

El importador conserva alturas, acordes, silencios, ligaduras de prolongación, hasta dos voces por pentagrama, cambios de clave y armaduras tradicionales de hasta siete alteraciones, tempos, calderones, arpegios, ciertas digitaciones y adornos simples. Usa las duraciones exactas. Además de los compases de negras, admite `2/2` y `3/2` con pulso de blanca, `3/8` con pulso de corchea, y `6/8`, `9/8` y `12/8` con pulso de negra con puntillo. Los cambios de compás actualizan el metrónomo y el agrupamiento de corcheas; los tempos compatibles se expresan en negras por minuto. Si un compás no cuadra o contiene figuras o métricas no admitidas, no inventa notas ni redondea el compás. El staccato, tenuto y acento de notas simples se muestran y afectan al sonido de referencia, no a la puntuación. Las dinámicas de `ppp` a `fff` reconocidas como indicaciones se muestran y ajustan la intensidad del modelo; en **Corregir dinámicas** puedes añadirlas, cambiarlas, quitarlas o indicar a qué mano se aplican. Las indicaciones de alcance dudoso deben cotejarse con el original.

Las ligaduras de fraseo con extremos inequívocos en la misma voz y pentagrama se dibujan, también al pasar de un sistema a otro. A diferencia de las ligaduras de prolongación, no cambian las duraciones, los ataques ni la evaluación. En **Corregir ligaduras de fraseo** puedes ajustar ambos extremos, elegir el lado del arco, añadir una omisión o quitar un arco mal reconocido. Los extremos sobre adornos, entre voces o pentagramas y las variantes no admitidas se señalan en el informe.

Los reguladores (horquillas de crescendo y diminuendo) con extremos reconocidos permanecen visibles en la partitura y en los fragmentos. En **Corregir reguladores** puedes cambiar sus extremos, tipo y mano. El modelo solo gradúa la intensidad entre marcas explícitas y coherentes, sin reguladores superpuestos ni cambios intermedios para esa mano. Si falta un nivel, la indicación es solo visual; tampoco se simula todavía un regulador desde o hasta el silencio. No afectan a la evaluación.

Las repeticiones simples, sin anidamiento ni casillas, conservan sus barras y se oyen en **Escuchar modelo** (dos a cuatro pasadas). El cursor vuelve al compás escrito. Los fragmentos solo repiten tramos enteros; en la práctica, con o sin tempo, se toca una vez cada compás escrito. Una casilla, un salto de navegación o un inicio con una ligadura entrante pueden impedir interpretar el recorrido con seguridad: el informe indica qué cotejar y se conserva el MusicXML. El pedal todavía no se interpreta.

## 3. Instalar para practicar

Cuando apruebes el borrador, valida e instala la copia local:

```powershell
py .\tools\import-score.py install 'C:\ruta\mostrada\borrador.json' --name mi-partitura
```

La instalación no sobrescribe un archivo existente. Reinicia Oído y busca el título en **Canciones → biblioteca**. Empieza por una mano y una sección breve en **A mi ritmo**, y compara **Escuchar modelo** con el original antes de practicar a tempo. Conserva la carpeta de revisión mientras te resulte útil; puedes borrarla después sin quitar la canción instalada. Nada de `data\imports\` ni `data\songs\` necesita publicarse.

## Preparar varias partituras de una vez

Guarda un manifiesto JSON fuera de Git, por ejemplo en `data\mi-lote.json`. Los nombres deben ser distintos; las rutas relativas se resuelven desde el manifiesto. `pages` es opcional y solo se usa con PDF.

```json
[
  {"name": "pieza-uno", "title": "Pieza uno", "input": "D:\\Partituras\\Libro.pdf", "pages": "8"},
  {"name": "pieza-dos", "title": "Pieza dos", "input": "D:\\Partituras\\Libro.pdf", "pages": "20-22"}
]
```

```powershell
py .\tools\import-score.py batch .\data\mi-lote.json
```

Añade `--list` para comprobar el manifiesto y si los archivos existen sin abrir los PDF ni crear borradores. El lote procesa las entradas en orden y continúa si una pieza falla. Al final imprime la ruta a `resumen.json`, con un borrador y un informe por pieza válida o el error y el informe para la que requiera corrección. Si hay algún error, devuelve un código distinto de cero incluso si otras piezas salen bien. **No instala nada**: revisa cada borrador y usa `install` solo con los que hayas cotejado.
### Reconocimiento automático y caché

**Convertir lote** lee los PDF con Copisteria a 300 ppp. Si la lectura ya existe y necesita correcciones, se vuelve a interpretar su MusicXML. **Volver a reconocer todos los PDF → Iniciar reconocimiento desde cero** vuelve a leer los borradores pendientes y conserva aparte las revisiones corregidas; no modifica las piezas instaladas ni los MusicXML directos. Las variantes de contraste y resolución que se describen en los resultados históricos son de Audiveris, no parte del flujo normal de Copisteria.

Una lectura que supera la validación es un borrador pendiente de cotejo, no una partitura confirmada. Si no hay borrador válido, una exportación interpretable, incluso si necesita elegir una parte o corregir un compás, tiene prioridad sobre fragmentos separados o un intento sin MusicXML. A igualdad de cobertura, se comparan las anomalías de compás y las carencias de cabecera; la cantidad de notas por sí sola no decide. El informe muestra la discrepancia si otra lectura contiene más compases. Si Audiveris exporta varios segmentos, se conservan por separado y se muestran las páginas de procedencia cuando constan en el registro. Dos segmentos pueden compartir página sin compartir los mismos compases; Oído no los concatena ni descarta uno automáticamente. En un XML con varias partes, elige la parte cotejada en **Ver error** antes de reinterpretarlo. No se unen partes arbitrariamente.

Si el OCR exporta un número de metrónomo acabado en `o` y el tempo de reproducción coincide con el prefijo truncado (por ejemplo, `7o` y `7`), Oído propone `70` y añade un aviso para cotejarlo. No corrige números ambiguos por proximidad ni cambia el MusicXML guardado.

En **Comparar estrategias de reconocimiento** verás compases, notas, silencios y anomalías de cada lectura. La elección no usa el número de avisos ni acepta que una lectura pierda compases o una proporción importante de notas para cuadrar. Si hay diferencias musicales entre estrategias, se avisa para el cotejo. No se mezclan exportaciones ni se inventan figuras. Los registros, PDF preparados y MusicXML de cada estrategia quedan bajo `data/imports/gui/jobs` exclusivamente en local. Al rehacer el lote, los borradores con correcciones guardadas quedan accesibles como **Revisión anterior conservada**. Las correcciones no se aplican a otra lectura ni se reintenta automáticamente la copia.

Para corregir una cabecera o una figura sin repetir OCR, usa **Reinterpretar la última lectura si sigue vigente**. La reutilización normal depende del PDF, las páginas, el perfil de reconocimiento, la versión del importador, el motor, sus ajustes y los idiomas OCR instalados. **Crear otra revisión** es distinto: solicita expresamente una copia para reinterpretar un MusicXML histórico y no sirve para recuperar elementos que no se exportaron.

#### Cómo se mide la fidelidad

`test/omr_reference_probe.py` prepara el PDF con Verovio y Edge desde una referencia MusicXML y compara localmente las lecturas de Audiveris. Cada nota coincidente debe tener la misma altura, posición, duración y pentagrama; además se cuentan los silencios, las voces por pentagrama, los compases y las indicaciones exportadas. La cuenta de marcas por tipo no verifica su posición ni confirma que todos los controles de reproducción de la referencia estén impresos.

`test/omr_benchmark.py` amplía la prueba: las referencias públicas enlazadas abajo se pasan con `--bach` y `--mozart`; el resto son partituras sintéticas reproducibles, grabadas en dos fuentes, con páginas vectoriales y simulaciones de escaneo. Instala Playwright, Verovio, pypdf, pypdfium2 y Pillow en un entorno de pruebas separado. Indica un directorio de salida nuevo fuera del repositorio o dentro de `test/out/`. Los argumentos `--split tune` y `--split holdout` no comparten partituras. Mozart se etiqueta como `smoke`, no como validación inédita; `stress` contiene una prueba adicional con anacrusa, alteración y tresillos. Usa `--budget-audiveris` para el flujo habitual, `--all-audiveris` para la comparación exhaustiva, `--replay-budget` para evaluar el mismo criterio sobre salidas guardadas y `--homr` / `--oemer` con el ejecutable local de cada entorno. No se descargan partituras durante la prueba; configura y descarga los modelos externos por separado antes de medir.

El JSONL incluye duración, fallos por página cuando se conocen, recuentos de notas omitidas y añadidas, compases coincidentes y comparación del resultado compilado en Oído cuando es válido. La precisión, exhaustividad y F1 se calculan sobre **altura, tiempo, duración y pentagrama exactos**. Los recuentos de diferencias no miden minutos de corrección manual. La unión de MusicXML de páginas disjuntas en el benchmark sirve solo para medir motores de entrada por imagen; no implica unión automática en Oído.

Con el [preludio BWV 846 del corpus music21](https://github.com/cuthbertLab/music21/blob/40e95ae567fe8b8e35317447dc74d5cdbb2fb83d/music21/corpus/bach/bwv846.mxl) (34 compases, dos páginas), la lectura vectorial de 300 ppp acertó 253 de 601 notas; contraste, 406 de 601; escala de grises, 395 de 601; binarización, 410 de 601, pero con menos figuras coincidentes por duración que contraste. La estrategia elegida fue contraste: mejoró la lectura base y aún quedó bloqueada por una discrepancia de duración. El total de compases exportados no basta para darla por fiel.

En un [fragmento de la sonata K.545 de Mozart](https://github.com/cuthbertLab/music21/blob/40e95ae567fe8b8e35317447dc74d5cdbb2fb83d/music21/corpus/mozart/k545/movement1_exposition.mxl), la lectura vectorial omitió una de 191 notas y coincidió en 11 de 12 compases. Tres estrategias coincidieron en las 191 notas, los 12 silencios y sus voces; Oído seleccionó contraste. No se recuperó el control de tempo presente en el MusicXML de referencia. El ensayo no equivale a una inspección de todas las indicaciones del PDF.

**Comparación con otros motores.** HOMR 0.7.1 (CPU) reconoció 191/191 notas y 12/12 compases de Mozart, 412/601 notas de Bach y 1.153/1.360 notas exactas en 16 páginas sintéticas reservadas (85,0 % de F1 y 64/128 compases coincidentes). Los cuatro documentos reservados quedaron bloqueados en el importador: HOMR añadió al inicio un compás que solo contenía atributos. En una simulación sin ese compás, dos seguían bloqueados por una discrepancia de ritmo o métrica. No se elimina ese compás automáticamente: en una partitura desconocida podría ser música omitida. Oemer 0.1.8 produjo MusicXML tanto con ONNX Runtime 1.20.1 como con TensorFlow 2.16.2 y Keras compatible; ambos acertaron 148/191 notas y 8/12 compases en el mismo Mozart. No se extrapoló ese resultado a otras ediciones ni se incorporó ninguno de los dos motores. El código de [HOMR](https://github.com/liebharc/homr) tiene licencia AGPL-3.0 con permiso adicional para aplicaciones y sus pesos tienen licencia CC BY-SA 4.0; el código de [Oemer](https://github.com/BreezeWhite/oemer) se ofrece con licencia MIT. Oído no distribuye los modelos.

En el PDF vectorial de Mozart, la extracción directa encontró trazados de glifos pero ninguna estructura musical embebida: el texto recuperable no contenía símbolos musicales. Las coordenadas del dibujo pueden ayudar a localizar pentagramas, pero no determinan por sí solas las duraciones, voces o ligaduras. No se fusionan salidas de distintos motores por posición sin cotejar antes su continuidad.

#### Evaluación orientada a la revisión

En las cuatro piezas sintéticas reservadas (16 páginas, 128 compases), [Copisteria/Copista-28M](https://github.com/kobimusic/copisteria) acertó **1.203/1.360 notas exactas** (F1 **88,9 %**; 61 compases coincidentes). Dos borradores superaron la validación de Oído y otros dos quedaron bloqueados por solapamientos en una voz. Las variantes CPU y CUDA obtuvieron los mismos recuentos, con aproximadamente 16 y 42 segundos de proceso por lote de imágenes, respectivamente. En Mozart leyó 191/191 notas pero omitió dos silencios; el borrador seguía siendo instalable tras el cotejo. El detector ofrece coordenadas por símbolo en `reading.json`; que no reclasifique un símbolo no demuestra que lo haya leído bien.

[LEGATO 2](https://github.com/guang-yng/legato) recuperó las 191 notas y los 12 compases de Mozart en CPU y CUDA, y proporciona regiones por sistema. Detectó sistemas en las 16 páginas reservadas, pero el paso ABC → MusicXML produjo entre dos y tres partes en cada página. Como Oído no puede asignarlas sin ambigüedad al piano, no se informa una F1 de piano a partir de una unión supuesta. Las pruebas nuevas usaron las mismas referencias que el banco anterior, pero no todas las variantes vieron exactamente los mismos píxeles: las simulaciones de escaneo anteriores se reencapsularon en PDF JPEG para Audiveris. Los tiempos de las distintas sesiones no son una comparación controlada de rendimiento.

Copisteria y los pesos Copista-28M declaran Apache-2.0. LEGATO usa código MIT; los pesos del transcriptor tienen la licencia comunitaria Llama 3.2 y los del segmentador, AGPL-3.0. [SMT](https://github.com/antoniorv6/SMT) publica código MIT y modelos por sistema o página: consulta la licencia de cada checkpoint por separado. [Transcoda](https://github.com/btrkeks/transcoda) publica código AGPL-3.0 y pesos CC BY-NC 4.0; su representación de salida no cubre todas las marcas que necesita este importador. Ningún peso se redistribuye con Oído. Verovio tiene funciones experimentales de edición de MEI; OpenSheetMusicDisplay y VexFlow son renderizadores, no editores MusicXML integrales. El editor de revisión reutiliza la representación y la escucha de Oído para que la prueba corresponda a la versión que realmente se practicará.

Copisteria pasó a ser el motor provisional tras la comparación en ediciones reales. Los resultados de precisión no estiman el tiempo total de corrección, ni demuestran una ventaja humana en notas omitidas, texto expresivo y cambios de voz. La importación normal no ejecuta un segundo motor.

En el control de la instalación sobre Mozart, ambos motores produjeron borradores con las 191 notas exactas: Audiveris con el presupuesto habitual tardó 33,25 s; Copisteria CPU, 9,81 s. Es tiempo de reconocimiento, no de revisión. SMT de página completa produjo una lectura incompleta en CPU y CUDA; SMT NeXt por sistemas omitió todas las notas de uno de los cuatro sistemas del mismo control. No se calcula una F1 de página a partir de esas salidas. Transcoda no llegó a la inferencia en el entorno Windows probado por una incompatibilidad entre `datasets` y `huggingface_hub`; no se le asigna una puntuación.

Para probar una corrección de un error real del motor, se volvió a grabar ese Mozart con el metrónomo de la referencia impreso explícitamente: «Allegro, negra = 132». Copisteria conservó las 191 notas pero exportó 10 de los 12 silencios y no exportó el tempo. Oído ya representó las dos pausas en los huecos de las voces, pero usó 80 BPM como sugerencia. Con el PDF adjunto a la lectura, cinco acciones automatizadas (abrir la cabecera, abrir el formulario, introducir 132, escribir «Allegro» y guardar) restauraron ambos campos sin alterar los 193 eventos compilados de los 12 compases. Las ligaduras conservaron sus anclas, pero no la posición de arco explícita de la referencia. Esta prueba mide acciones de una corrección puntual conocida, no minutos de revisión de una persona ni fidelidad visual integral.

**Comparación local sin instalar piezas.** `test/omr_local_review.py` toma el mismo manifiesto que el panel gráfico, aplica la misma selección de páginas físicas a cada motor y guarda `results.jsonl`, MusicXML y diagnósticos en una carpeta nueva fuera del repositorio. Audiveris se ejecuta localmente con el presupuesto habitual. Añade `--commands` para comparar un ejecutable local de confianza; cada adaptador recibe `{pdf}` y escribe `{out}`. El adaptador `test/omr_copisteria.py` incluye el procesamiento por páginas para las pruebas; no resuelve continuidad entre páginas ni acredita fidelidad. No uses adaptadores que envíen archivos a servicios externos. El comando no añade piezas a la biblioteca ni modifica el lote:

```powershell
$lab = "$env:LOCALAPPDATA\Oido\omr-lab"
$oido = "$env:LOCALAPPDATA\Programs\Oido"
& "$lab\env\Scripts\python.exe" "$oido\test\omr_local_review.py" `
  "$oido\data\lote-pendientes-oido.json" "$lab\comparacion-1" `
  --commands "$lab\commands.json"
```

En otro equipo, crea el entorno de laboratorio como se indica arriba y configura el JSON con un nombre de motor y una lista de argumentos: Python absoluto, adaptador absoluto, `"{pdf}"`, `"{out}"`, `"--checkout"` y la carpeta de Copisteria con sus pesos. Sin referencias de la misma edición no se calculan precisión ni exhaustividad. Con `--references`, coloca `<nombre-del-manifiesto>.musicxml` por pieza en un directorio local. Para comparar esfuerzo, abre cada MusicXML en Oído, mide desde que empieza el cotejo hasta que lo terminas y anota acciones y errores silenciosos por pieza. No confundas el número de avisos ni el tiempo del reconocedor con dicho esfuerzo.

#### Comparación experimental en Oído

En **Importar partituras**, pulsa **Comparar motores** en la ficha de un PDF. Audiveris, Copisteria y HOMR reciben las mismas páginas rasterizadas a 300 ppp y se ejecutan localmente, por turno. Se necesitan los tres motores y sus pesos locales: Copisteria usa `omr-lab/env` y `omr-lab/copisteria`; HOMR 0.7.1 usa `omr-lab/homr-env`. Instala e inicializa los pesos antes de abrir documentos privados; la comparación no los descarga. Los resultados se consultan dentro de la pieza. **Iniciar otra comparación** crea una tanda nueva; volver a abrir la pantalla no repite el reconocimiento. **Archivar resultado** lo retira de la vista sin borrar el PDF, el borrador ni las correcciones; se puede restaurar. Los reintentos masivos no reinician las comparaciones.

Cada ficha muestra el tiempo de reconocimiento (sin rasterización), el número de avisos, los guardados con cambios y una estimación del tiempo de revisión con la ventana enfocada. El reloj se pausa aproximadamente tras 60 s sin interacción; no mide atención ni cuenta correcciones por nota. Los datos se guardan en `data/imports/gui/jobs`. Un resultado sin avisos no acredita fidelidad musical. Para comparar esfuerzo, coteja las mismas páginas hasta un mismo criterio de fidelidad e incluye los errores que encuentres aunque Oído no los haya señalado.

Copisteria permite saltar a las zonas que reinterpretó respecto de su detector, sin atribuirlas a un compás concreto ni presentarlas como errores confirmados. Si dos notas en una misma voz se solapan, el detalle conserva las figuras reconocidas; cuando el compás es editable, el usuario reconstruye la voz solapada cotejando el original. No se descarta ni se mueve ninguna nota automáticamente. Si HOMR exporta una cabecera sin figuras como si fuese un compás, la ficha permite trasladar sus atributos al siguiente compás tras confirmar en el PDF que no falta música. Las coordenadas de pentagramas de HOMR se conservan en el espacio de su imagen preprocesada, no se superponen al PDF original.

Para reproducir una prueba pública, ejecuta `test/omr_compare.py PDF MUSICXML SALIDA` en el entorno de pruebas con los tres motores locales. Usa el PDF y MusicXML de la misma edición. El informe guarda huellas de las imágenes, coincidencias de notas (altura escrita, ataque, duración y pentagrama), silencios, voces, compases y recuentos de indicaciones. Un compás exacto en esta tabla coincide en notas, silencios y voces normalizadas; los cambios de armadura, expresión y otras indicaciones se cuentan aparte. Los tiempos incluyen los arranques de cada motor. Las coincidencias de indicaciones son recuentos de XML, no una verificación de su colocación.

| Control (CPU, mismas imágenes) | Audiveris | Copisteria | HOMR |
|---|---:|---:|---:|
| Sintéticos reservados, 16 páginas: F1 exacta | 62,88 % en 2/4 exportaciones | 88,73 % | 84,87 % |
| Compases exactos, sintéticos | 14/128 (64 no exportados como obra completa) | 62/128 | 62/128 |
| Tiempo, sintéticos, incluidos fallos | 84,00 s | 75,16 s | 63,19 s |
| Mozart K.545 + Bach BWV 846, regrabados desde music21: notas exactas | 598/792 | 790/792 | 603/792 |
| [Beethoven, *Danse Villageoise*, PDF y MusicXML publicados juntos](https://musicnotesdir.com/piece/beethoven-danse-villageoise-beethoven/): notas exactas | 664/666 | 664/666 | 665/666 |
| Beethoven: compases exactamente coincidentes | 60/61 | 58/61 | 60/61 (5 compases adicionales) |
| Beethoven: tiempo / borrador instalable tras cotejo | 23,27 s / no | 12,22 s / sí | 18,84 s / no |
| [Chopin, *Nocturno op. 9 n.º 2*, PDF publicado y MusicXML de la misma edición](https://musicnotesdir.com/piece/chopin-chopin-nocturne-op-9-no-2-e-flat-major/): F1 exacta | 83,20 % | 86,93 % | 83,70 % |
| Chopin: compases exactamente coincidentes | 18/38 | 10/38 | 23/38 |
| Chopin: tiempo / borrador instalable tras cotejo | 41,09 s / no | 21,45 s / no | 29,47 s / no |

Los controles de Beethoven y Chopin son ediciones digitales publicadas, no facsímiles históricos. En Chopin se exportaron las cuatro páginas en los tres motores; Audiveris bloqueó por cabecera sin métrica, Copisteria por notas solapadas y HOMR por duración inicial no confirmada. Los resultados reservados usan dos grabados digitales y no las simulaciones JPEG de la tanda anterior. En ese control sintético ningún motor conservó los cuatro eventos de tempo de la referencia; no todos se imprimen en el PDF. En Bach, Copisteria acertó 599/601 notas pero bloqueó el primer compás por un solapamiento real. En HOMR, la cabecera vacía fue el primer bloqueo de las cuatro pruebas sintéticas: su traslado confirmado habilitó un borrador, mientras los otros tres conservaron errores de duración o de adorno. LEGATO sigue fuera de la clasificación: sus exportaciones ABC → MusicXML multiparte no establecen una correspondencia inequívoca entre voces del piano. Estas pruebas no miden tiempo humano de cotejo y no bastan para elegir un motor principal.
