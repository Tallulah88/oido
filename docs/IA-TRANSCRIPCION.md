# Transcribir partituras con una IA externa

Este es el flujo recomendado para añadir partituras a Oído. Una IA multimodal, la que prefieras, lee el PDF y escribe el JSON nativo de Oído. Oído lo valida, lo muestra y lo incorpora a la biblioteca. No hace falta ningún proveedor ni clave de API: todo ocurre en tu equipo salvo lo que tú decidas enviar a la IA.

## 1. Descargar el kit

En **Canciones**, pulsa **Kit de transcripción para IA**. Se descarga `Oido-kit-transcripcion-IA-<fecha>-v<formato>-<revisión>-<huella>.zip` con:

| Archivo | Para qué sirve |
|---|---|
| `Oido-especificacion-IA.md` | Especificación completa del formato. Las listas de duraciones, tonalidades, compases, dinámicas, indicaciones y limitaciones se generan desde el código, así que siempre coinciden con lo que Oído acepta. |
| `oido-validar.mjs` | Validador portable: es el mismo código de Oído empaquetado en un único archivo, sin dependencias. `node oido-validar.mjs cancion.json` valida y audita; `--listado` muestra la lectura compás a compás; `--json` da el resultado estructurado. Códigos de salida: 0 válido, 1 inválido, 2 error de uso. |
| `Prompt-transcripcion.txt` | Prompt maestro, independiente del proveedor. |
| `ejemplos/*.json` | Siete partituras de prueba con escritura básica, vueltas y saltos, voces, manos, expresión, pedal, ligaduras mixtas, paréntesis editoriales y tempo en compás compuesto. |
| `VERSION.json` | Versión del formato, formatos admitidos, revisión de Oído, compatibilidad y contenido. |

El kit no contiene canciones de tu biblioteca, rutas personales ni credenciales. También se puede generar sin la aplicación: `node tools\build-ai-kit.mjs <carpeta>`.

Para ensayar el proceso, abre `ejemplos/07-eco-en-seis-por-ocho.json`. En el primer compás el primer Re de la derecha se puede omitir. El siguiente, con doble paréntesis en el JSON, sigue siendo obligatorio en la segunda corchea. El pulso de 60 negras con puntillo por minuto se declara como 90 negras. Al pasar a 48 negras con puntillo se declaran 72 negras. Al desplegar las vueltas hay seis compases y una duración de 13 segundos. Sin vueltas son cuatro compases y 9 segundos. Comprueba también la segunda visita de la llamada y los 5 segundos de la respuesta.

Para comprobar el archivo generado usa `node oido-validar.mjs cancion.json --estricto --listado`. Una clave duplicada siempre bloquea la entrada. El modo estricto bloquea además propiedades desconocidas aunque el resto sea válido.

`VERSION.json` indica la revisión base (o `sin-git`), la fecha UTC y las huellas SHA-256 de los archivos. La huella del contenido se calcula sobre la lista JSON compacta UTF-8 de pares `[nombre, sha256]` ordenada por nombre, excluyendo el propio manifiesto. El nombre del ZIP usa los primeros doce dígitos hexadecimales. Identifica el contenido incluso si hay cambios locales sin confirmar.

## 2. Pedir la transcripción

Adjunta a la IA el PDF y el ZIP (o sus archivos), y pega el prompt indicando el título y, si procede, el arreglo y las páginas. El prompt exige fidelidad antes que rapidez, un segundo cotejo independiente con el PDF, atención especial a octavas, alteraciones, claves, polifonía y notas cruzadas, no inventar nada, ejecutar el validador si la IA puede, y un informe de limitaciones con compás, pulso y voz. Pide que entregue un archivo `.json` descargable y, si quieres, el informe en `.md`.

## 3. Importar

**Importar canciones (JSON)** admite varios archivos a la vez, por selección o arrastrándolos. Cada archivo se trata por separado: uno con errores no bloquea los demás.

- **Validación.** Los errores (por ejemplo, un compás que no suma) indican el compás afectado. La auditoría añade observaciones sobre señales de una lectura dudosa: una armadura sospechosa (muchas notas con la misma alteración accidental), acordes que una mano no abarca, saltos de octava improbables, notas fuera del piano, compases sin notas y campos que Oído ignoraría.
- **Vista previa.** La partitura tal como se practicará y **Escuchar** para oírla antes de añadirla. También se muestran el resumen musical, los metadatos y las funcionalidades que usa.
- **Original e informe.** Consérvalos por separado. Revisa los pasajes dudosos con la fuente externa antes de practicar. Oído no recibe esos documentos.
- **Duplicados y versiones.** Oído compara título, compositor, arreglista y contenido. Si es la misma partitura, lo indica. Para una versión de una canción existente puedes elegir entre **Actualizar** y **Añadir como canción aparte**. Actualizar protege la versión anterior y conserva la identidad del arreglo. Si cambia la revisión musical, sus intentos se separan al comparar el progreso. Un arreglo distinto se añade como canción nueva.
- **Deshacer.** Cada importación queda registrada y se puede deshacer mientras no hayas modificado el archivo después.

Las canciones aparecen en la biblioteca al momento, sin reiniciar, y **Practicar** las abre directamente.

## Validez técnica no es fidelidad

Un JSON válido solo garantiza que Oído puede dibujarlo, reproducirlo y corregirlo. No garantiza que coincida con el PDF. Escucha la vista previa y compara algunos compases con el original, sobre todo los que el informe de la IA o la auditoría señalen como dudosos.

## Formatos 2 y 3

Los archivos sin `"format"` son formato 1 y se comportan exactamente igual que antes. Con `"format": 2` se añade:

- **Repeticiones:** casillas de 1.ª, 2.ª y n.ª vez, más de dos pasadas, repeticiones abiertas («ad lib.»), D.C., D.S., Coda y Fine. Por defecto se practica el recorrido desplegado, con los números de compás impresos; en el ajuste **Repeticiones** puedes elegir «Una pasada por compás».
- **Mano frente a pentagrama:** `:lh`, `:rh` asignan la mano y `:up`, `:down` cambian de pentagrama (con barras cruzadas). La práctica de una mano usa la mano, no el pentagrama.
- **Notas opcionales:** `(E4)` se dibujan entre paréntesis y por defecto no se exigen.
- **Digitación parcial:** en un acorde, `/1x5` indica solo los dedos escritos.
- **Swing:** la reproducción y la referencia temporal se ajustan; la notación no cambia.
- **Tempo:** rit., accel. y a tempo con inicio, final y objetivo producen una curva de tempo real, con la opción de mantener el tempo alcanzado.
- **Pedal, arpegios entre pentagramas y cifrados complejos:** `Gsus4(add9)`, `C7(b9,#11)`, `F6/9`, inversiones…

La sintaxis exacta está en [`ia/especificacion.md`](ia/especificacion.md) y en los ejemplos de [`ia/ejemplos/`](ia/ejemplos/).

Formato 3 (`"format": 3`) admite cadenas de ligadura con cabezas opcionales y obligatorias en cualquier combinación, y notas obligatorias entre paréntesis editoriales mediante `((E4))`. En una cadena, la marca de opcionalidad solo afecta al ataque inicial; las continuaciones no se reatacan. También permite un cierre libre en el último ataque del compás final, aun con notas previas o silencios posteriores, y reconoce acordes de dos o más alturas. Los archivos de formatos 1 y 2 conservan su interpretación anterior.

## Practicar en otra tonalidad

Transcribe siempre la tonalidad escrita en el PDF. Después, **Canciones → Transportar** permite cambiar a cualquier tonalidad del mismo modo o indicar semitonos ascendentes y descendentes, sin modificar el JSON ni necesitar otra transcripción. La escritura, los cifrados y los cambios de armadura se transportan junto con lo que suena y se evalúa. Las digitaciones no se inventan ni se adaptan automáticamente. El PDF continúa en su tonalidad original; el progreso de cada transporte queda separado y **Restaurar original** recupera el original íntegro. El transporte es un ajuste de práctica para los formatos 1, 2 y 3. No modifica la transcripción.

## Límites conocidos

- Grupos irregulares distintos de tresillo y dosillo, doble puntillo, dobles alteraciones, trinos, trémolos, glissandos, más de dos voces por pentagrama, pedales distintos del de resonancia y repeticiones anidadas no se representan. La IA debe documentar en su informe cómo los ha resuelto.
- El cifrado se muestra pero no se evalúa durante la práctica.
- La posición vertical de las barras cruzadas es fija, y el recorrido desplegado supone que ambos pentagramas tienen los mismos compases (el validador lo exige).
