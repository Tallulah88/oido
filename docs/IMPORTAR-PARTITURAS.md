# Importar partituras a Oído

El importador funciona por línea de comandos, sin subir documentos ni abrir el servidor. En PowerShell, sitúate en la carpeta desde la que arrancas Oído. La instalación habitual de Windows está en `$env:LOCALAPPDATA\Programs\Oido`.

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

El importador conserva alturas, acordes, silencios, ligaduras de prolongación, hasta dos voces por pentagrama, cambios de clave y armadura, tempos, calderones, arpegios, ciertas digitaciones y adornos simples. Usa las duraciones exactas: si un compás no cuadra o contiene figuras o métricas no soportadas (por ejemplo, `6/8`), no inventa notas ni redondea el compás. Dinámicas, articulaciones, horquillas, pedal, ligaduras de fraseo, repeticiones y otras indicaciones que Oído no puede representar se conservan en el MusicXML y se señalan en el informe; no pasan a la práctica ni a la corrección. En algunos adornos se propone una altura auxiliar a partir de la armadura: coteja alteraciones y forma de ejecución.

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
