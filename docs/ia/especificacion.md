# Oído · Especificación del formato de canciones para transcripción con IA

> Versión del formato: **{{FORMATO}}** · Formatos que acepta esta versión de Oído: {{FORMATOS}} · Generado el {{FECHA}} a partir del código de Oído ({{REVISION}}).
>
> Este documento, el validador `oido-validar.mjs` y los ejemplos salen del mismo código que usa Oído. Si el validador y este texto discrepan, manda el validador.

## 1. Propósito y principios

Una canción de Oído es **un único objeto JSON** que describe una partitura de piano para aprender y practicar: lo que está escrito (notas, figuras, digitación, articulaciones, dinámicas, forma) y, por separado, cómo se interpreta (repeticiones expandidas, swing, rit., pedal…).

Principios que debe respetar quien transcriba:

1. **Fidelidad antes que rapidez.** Se transcribe exactamente el arreglo de la partitura recibida: mismas notas, octavas, alteraciones, figuras, voces, digitaciones y forma. No se simplifica, no se «mejora» y no se completa con otra versión de la obra.
2. **No inventar.** Si algo no está escrito (digitación, dinámica, pedal, cifrado, tempo), no se añade. Un campo opcional ausente es correcto; un dato inventado es un error.
3. **Lo escrito y lo interpretado se separan.** Se escriben corcheas iguales y se declara `swing`; se escribe la repetición una vez y se declara `repeats`; se escribe la figura con su duración real y el rit. aparte.
4. **Validez técnica ≠ fidelidad musical.** Que el validador acepte el archivo solo significa que Oído puede usarlo. La fidelidad se comprueba comparando con el PDF, compás a compás.
5. **Si algo no se puede representar,** se elige la representación más cercana que no altere lo que se toca y se documenta en el informe (compás, pulso, voz y elemento).

## 2. Estructura general

```json
{
  "format": 2,
  "title": "Título",
  "composer": "Compositor",
  "arranger": "Arreglista",
  "source": "Edición o PDF de origen",
  "key": "C",
  "time": [4, 4],
  "bpm": 90,
  "rh": "…compases de la mano derecha separados por |…",
  "lh": "…compases de la mano izquierda…"
}
```

- Codificación UTF-8, JSON estricto: comillas dobles, sin comentarios, sin comas finales, sin bloques ```` ``` ````.
- Los nombres de campo distinguen mayúsculas. Un campo desconocido no impide importar, pero el auditor avisa (puede ser una errata).
- `"format": 2` es necesario para usar cualquier función marcada **(v2)**; `"format": 3` para las funciones **(v3)**. Formato 3 incluye las funciones de formato 2. Sin `format`, el archivo es de formato 1 y Oído rechaza las funciones nuevas en lugar de interpretarlas de otra forma.

### 2.1 Campos

{{CAMPOS}}

## 3. Compases, pulsos y numeración

- Los compases se separan con `|` dentro de cada voz. **Todas las voces deben tener el mismo número de compases** y cada compás debe sumar exactamente su duración (o la de `partialBars`). Un compás vacío no existe: se escribe un silencio (`rw`, `rh.`…).
- **Numeración impresa:** si hay anacrusa (`pickup` > 0), el compás incompleto inicial es el **0** y el primero completo es el **1**; si no, el primero es el **1**. Todos los campos que indican compás (`changes`, `sections`, `repeats`, `markers`, `jumps`, `dynamics`, `slurs`, `pedal`, `tempoDirections`, `expression`…) usan esta numeración.
- **Pulsos:** `beat` se mide en **negras desde 1** dentro del compás, sea cual sea el compás: en 4/4 van de 1 a 4; en 6/8 de 1 a 3,5 (la segunda negra con puntillo empieza en 2,5). Se admiten decimales (`2.5` = la corchea tras la negra 2). Un final de tramo puede ser «duración del compás + 1» (por ejemplo `5` en 4/4) para indicar el final exacto del compás.
- `pickup`: duración de la anacrusa en negras (por ejemplo `1` para una negra, `0.5` para una corchea).
- `partialBars`: compases más cortos que su compás nominal en mitad de la pieza (por ejemplo el compás que completa una anacrusa antes de una repetición): `[{"bar": 16, "beats": 3}]`.

## 4. Notas, acordes y silencios

Cada voz es una cadena de **símbolos** separados por espacios. Cada símbolo es una altura (o acorde o silencio) seguida de una duración y, opcionalmente, de modificadores **en este orden**:

```
altura | [acorde] | r   duración   tresillo   puntillo   ~   /dedos   ^   !   @adorno   %articulación   :mano   :pentagrama
```

### 4.1 Alturas

- Nombre en inglés `A`–`G`, alteración opcional `#` (sostenido), `b` (bemol) o `x` (doble sostenido), y octava científica: **C4 es el do central**; B3 es la nota inmediatamente inferior a C4; Cb4 suena como B3 y B#3 como C4.
- La altura se escribe **siempre absoluta**: `F#4` es fa sostenido aunque la armadura ya lo tenga. Oído decide qué alteraciones imprimir. Si en el PDF hay un becuadro, se escribe la nota natural (`F4`).
- Rango del teclado: A0–C8.
- Doble bemol: no existe en la sintaxis; escribe la enarmónica (por ejemplo `A4` en lugar de B𝄫4) y anótalo en el informe.

### 4.2 Duraciones

{{DURACIONES}}

- **Tresillos y dosillos:** un `3` tras la figura la convierte en tresillo (2/3 de su valor): `C5e3 D5e3 E5e3` ocupan una negra. Un `2` la convierte en dosillo (3/2 de su valor, en compases compuestos). Otros grupos irregulares (quintillos, seisillos…) no se admiten: ver §15.
- **Puntillo:** `.` tras la figura (`q.` = 1,5 negras). No hay doble puntillo: se escribe la figura con puntillo ligada a la siguiente (`C4q.~ C4s`).
- **Ligadura de prolongación:** `~` al final de la nota que continúa: `C4h~ C4q`. La nota siguiente de la misma voz debe tener la misma altura. En acordes, cada nota puede llevar la suya: `[C4~ E4 G4~]h [C4 F4 G4]q`.

### 4.3 Acordes

`[C4 E4 G4]q` — notas entre corchetes, de grave a agudo o en cualquier orden, sin repetir alturas. Cada nota de un acorde puede llevar sus propios `~`, paréntesis `(E4)` y mano `:lh`/`:rh` **(v2)**: `[G3:lh C4 (E4) G4~]h`.

### 4.4 Silencios

`r` + duración: `rq`, `re`, `rh.`, `rw`. Para un compás entero de silencio usa la figura que llena el compás (`rw` en 4/4, `rh.` en 3/4, `rq.` en 3/8, `rh.` en 6/8).

### 4.5 Modificadores

| Sufijo | Significado | Ejemplo |
|---|---|---|
| `~` | Ligadura de prolongación a la nota siguiente | `G4h~ G4q` |
| `/n` | Digitación: un dedo (1–5) por nota, **de grave a agudo** | `E4q/3`, `[C4 E4 G4]h/135` |
| `/…x…` **(v2)** | Digitación parcial: `x` = nota sin dedo escrito | `[C4 E4 G4]h/1x5` |
| `^` | Calderón | `C5h^` |
| `!` `!up` `!down` | Arpegio (normal, hacia arriba, hacia abajo) | `[C4 E4 G4 C5]h!` |
| `@gP` `@mP` `@pP` | Apoyatura breve, mordente inferior, mordente superior con la nota auxiliar `P` | `D5q@gE5`, `C5q@pD5` |
| `%staccato` `%tenuto` `%accent` | Articulación | `G4e%staccato` |
| `:lh` `:rh` **(v2)** | Mano que toca la nota si no es la del pentagrama | `G4q:lh` |
| `:up` `:down` **(v2)** | Dibujar la nota en el otro pentagrama (notas cruzadas) | `C4e:up` |
| `( )` **(v2)** | Nota opcional (entre paréntesis en la partitura) | `(E5)q`, `[C4 (E4) G4]q` |
| `(( ))` **(v3)** | Nota obligatoria cuyos paréntesis son editoriales o de cortesía | `((E5))q`, `[C4 ((E4)) G4]q` |

- La digitación cuenta las notas **que suenan** de grave a agudo. Si solo una parte del acorde tiene dedo escrito, en formato 2 usa `x` para las demás; en formato 1 hay que dar todas o ninguna. Una digitación compuesta solo de `x` no es válida: omítela.
- Sobre las notas ligadas (que no se vuelven a pulsar) no se escribe digitación.
- `(E4)` significa que el ataque es opcional; `((E4))` dibuja una sola pareja de paréntesis, pero el ataque sigue siendo obligatorio. Usa `(( ))` solo cuando el carácter editorial/cortesía esté claro en la partitura: no lo deduzcas de una nota dudosa.
- **(v3)** Una cadena `~` puede mezclar cabezas opcionales y obligatorias, también parcialmente dentro de un acorde. La obligatoriedad de tocarla se decide en el primer ataque no ligado: si ese inicio es opcional, se puede omitir toda la cadena; si es obligatorio, hay que atacarlo. Las continuaciones nunca son ataques nuevos, aunque cambie su marca gráfica. Si se toca la cadena, se mantiene la misma tecla por todas sus duraciones escritas; una cabeza parentética editorial no la convierte en opcional.
- La práctica muestra liberaciones y reataques de una ligadura, pero no califica cuánto se mantuvo la tecla ni si se usó el pedal. El pedal de resonancia puede prolongar el sonido, no sustituye la tecla físicamente mantenida.
- `%space` es una marca interna para separar visualmente; no la uses en transcripciones.

### 4.6 Directivas de pentagrama

Entre símbolos se pueden escribir cambios de clave y líneas de octava. **No cambian la altura escrita**: las notas se siguen escribiendo con su altura real.

| Directiva | Efecto |
|---|---|
| `{treble}` `{bass}` | Cambio de clave desde ese punto |
| `{8va}` `{8vb}` | Empieza una línea de octava alta/baja (la altura sigue siendo la real que suena) |
| `{loco}` | Termina la línea de octava |

Clave inicial: `rhClef` y `lhClef` (`"treble"` o `"bass"`); por defecto, sol para `rh` y fa para `lh`.

## 5. Voces, manos y pentagramas

Son tres conceptos distintos:

- **Pentagrama:** dónde se dibuja. `rh`/`rh2` son el pentagrama superior y `lh`/`lh2` el inferior.
- **Voz:** línea rítmica independiente dentro de un pentagrama. `rh2`/`lh2` son la segunda voz (plicas opuestas). Cada voz debe completar todos los compases; usa silencios donde calle.
- **Mano:** quién toca la nota. Por defecto, la mano del pentagrama. **(v2)** `:lh`/`:rh` asignan la nota (o una nota de un acorde) a la otra mano sin moverla de pentagrama.

Casos típicos:

| Lo que muestra la partitura | Cómo se escribe |
|---|---|
| Melodía arriba y acompañamiento abajo | `rh` y `lh` |
| Dos voces con plicas opuestas en el mismo pentagrama | `rh` + `rh2` (o `lh` + `lh2`) |
| Notas en el pentagrama superior tocadas por la izquierda («m.i.») | en `rh`/`rh2` con `:lh` **(v2)** |
| Una nota de un acorde tocada por la otra mano | `[G3:lh C4 E4]h` **(v2)** |
| Notas de la mano izquierda escritas en el pentagrama superior (cruce) | en `lh` con `:up` **(v2)** |
| Grupo con barra que cruza de un pentagrama a otro | notas de la voz con `:up`/`:down`; Oído dibuja la barra entre pentagramas **(v2)** |
| Ligadura de prolongación que pasa de un pentagrama al otro | `crossStaffTies` (obliga a practicar con ambas manos) |

`practiceGrouping: "staff"` solo se usa cuando la partitura **no** permite saber qué mano toca cada nota (por ejemplo, una reducción ambigua): la práctica se ofrece «por pentagramas» en vez de «por manos».

## 6. Armadura, compás y sus cambios

- `key`: tonalidad inicial. Valores: {{TONALIDADES}}. La armadura se deduce de la tonalidad; elige la tonalidad cuya armadura coincide con la impresa (mayor o relativa menor según la música).
- `time`: `[numerador, denominador]`. Compases admitidos: {{COMPASES}}.
- `changes`: `[{"bar": 17, "key": "G"}, {"bar": 25, "time": [3, 4]}]`. Cada cambio rige desde el principio de ese compás.

## 7. Tempo

- `bpm`: tempo escrito en **negras por minuto** (30–260), aunque el compás sea 6/8 o 2/2. Conversión: ♩. = 60 → `90`; 𝅗𝅥 = 60 → `120`; ♪ = 120 → `60`. Si falta la cifra de metrónomo, omite `bpm`. Oído utilizará 80 negras/min para practicar. Una sugerencia de tempo estimado solo pertenece al informe externo.
- `openingTempoText`: texto de la indicación inicial tal como aparece («Andante», «Medium swing»; máximo 48 caracteres).
- `tempoChanges`: cambios de metrónomo escritos: `[{"bar": 33, "beat": 1, "bpm": 72}]`.
- `tempoDirections`: indicaciones textuales en un compás: {{INDICACIONES_TEMPO}}. Una por compás. **(v2)** `beat` sitúa la indicación en un pulso concreto.
- `expression`: pasajes de tempo flexible: {{EXPRESION}}. `{"kind": "rit", "from": 31, "to": 32}`.
  - En formato 1 solo amplían la tolerancia rítmica de la práctica.
  - **(v2)** Con `fromBeat`, `toBeat`, `target` y `hold`, rit./rall./accel. son una **curva real de tempo** en la reproducción y en «Con ritmo»: `target` es el factor de tempo alcanzado al final (rit./rall. por defecto 0,75; accel. 1,25; admitido 0,3–2) y `hold: true` mantiene ese tempo después del pasaje hasta un «a tempo» o un cambio de tempo. `rubato` no admite curva.
  - Un `tempoDirections` del mismo tipo en el mismo punto (por ejemplo `rit` en el compás y pulso donde empieza la curva) se imprime una sola vez.
- **(v2)** `swing`: `{"unit": "e", "ratio": "triplet"}` — las corcheas (`"e"`) o semicorcheas (`"s"`) escritas iguales se tocan desiguales. `ratio` puede ser `"triplet"` (2:1) o un número entre 0,5 y 0,75 (proporción de la primera). La partitura se sigue dibujando con figuras iguales.
  - Un grupo irregular explícito mantiene recta la pareja de swing afectada en todas las voces. No vuelvas a escribir como tresillos unas corcheas ya indicadas como swing.
- En una curva, el factor multiplica el metrónomo vigente en cada instante. Un cambio interior conserva el factor alcanzado. Un cambio o `aTempo` en el extremo cancela `hold`. Si hay un `aTempo` interior revisa el punto de fin de la curva. El texto y la curva coincidentes solo se interpretan una vez.
- El calderón (`^`) prolonga la escucha y la práctica guiada. Sin guía, Oído adapta el margen de la interpretación. Un calderón no autoriza a abandonar el pulso de la otra mano.

## 8. Dinámicas, reguladores y ligaduras de fraseo

- `dynamics`: `[{"bar": 1, "beat": 1, "kind": "mf"}]`. Valores: {{DINAMICAS}}. `hand` opcional (`"right"`/`"left"`) si la dinámica afecta solo a un pentagrama.
- `wedges`: reguladores `{"kind": "crescendo"|"diminuendo", "start": {"bar", "beat"}, "end": {"bar", "beat"}, "hand"?, "niente"?}`.
- `slurs`: ligaduras de fraseo `{"hand": "right"|"left", "voice": 1|2, "start": {"bar", "beat"}, "end": {"bar", "beat"}, "side"?: "above"|"below"}`. Los extremos deben coincidir con ataques de esa voz.

## 9. Forma: repeticiones, casillas y saltos

`repeats` describe barras de repetición. En la práctica, **formato 2 se toca en el orden real** (repeticiones y saltos expandidos) y la partitura muestra «compás 3 (2.ª vez)»; formato 1 se practica tal como está escrito, salvo que el usuario elija expandir.

```json
"repeats": [
  { "from": 1, "to": 9, "times": 2, "explicitStart": false,
    "endings": [ { "from": 8, "to": 8, "passes": [1] }, { "from": 9, "to": 9, "passes": [2] } ] }
]
```

- `from`: primer compás repetido. `explicitStart`: `true` si hay barra de inicio de repetición `|:` impresa; `false` si se repite desde el principio sin barra.
- `times`: número total de pasadas (2–8 en v2; 2–4 en v1).
- **(v2)** `endings`: casillas consecutivas tras el tramo común; cada una con las pasadas en que se toca (`[1, 2]` = «1., 2.»). Deben cubrir todas las pasadas, la última casilla es la de la última pasada, y `to` es el último compás de la última casilla.
- Formato 1 (heredado): `firstEnding` y `secondEndingEnd` con `times: 2`; aquí `to` es el final de la primera casilla.
- **(v2)** `open: true`: repetición abierta («ad lib.»/vamp); Oído la practica `times` veces.
- Los tramos no pueden solaparse ni anidarse.
- **(v2)** `markers`: `[{"bar": 5, "kind": "segno"|"coda"|"toCoda"|"fine"}]` (una de cada como máximo).
- **(v2)** `jumps`: `[{"bar": 24, "kind": "dc"|"ds", "until": "end"|"fine"|"coda", "withRepeats": false}]`. El salto se produce al **final** del compás indicado. Tras un D.C./D.S. no se repite (solo se toca la última casilla), salvo `withRepeats: true`. «al Coda» salta desde el compás con `toCoda` al compás `coda`.

## 10. Arpegios y pedal

- Arpegio en un pentagrama: `!`, `!up`, `!down` en el acorde.
- **(v2)** `jointArpeggios`: `[{"bar": 4, "beat": 1, "direction": "up"}]` — una sola línea ondulada que abarca los dos pentagramas; ambos deben tener notas en ese punto y se tocan como un único arpegio de grave a agudo (o al revés con `"down"`).
- **(v2)** `pedal`: pedal de resonancia `[{"start": {"bar": 3, "beat": 1}, "end": {"bar": 3, "beat": 3}}]`. Los tramos no se solapan; un cambio de pedal es un tramo que termina donde empieza el siguiente. Afecta a la reproducción (las notas se sostienen) y se dibuja «Ped. … *».

## 11. Cifrado americano

`chords`: un segmento por compás separado por `|`; dentro, símbolos separados por espacios que se reparten el compás a partes iguales, o con `@pulso` para fijarlos: `"C | Am7 D7@3 | G/B | %"`. `%` deja el compás sin símbolo nuevo.

Gramática del símbolo: raíz (`C`, `F#`, `Bb`) + calidad opcional + bajo opcional (`/E`). La calidad combina, en este orden: color de tríada (`m`, `min`, `-`, `dim`, `°`, `ø`, `aug`, `+`), extensión (`6`, `6/9`, `69`, `7`, `9`, `11`, `13`, `5`, `maj7`, `M7`, `Δ7`…), y después `sus`, `sus2`, `sus4`, `add9`, `add#11`, alteraciones `b5 #5 b9 #9 #11 b13`, `no3`, `omit5`, `alt`, opcionalmente entre paréntesis y separados por comas. Ejemplos válidos: `Gsus4(add9)`, `C7(b9,#11)`, `Am(maj7)`, `Bø7`, `Eb13sus4`, `F6/9`, `C/G`, `/B`.

El cifrado es informativo: se muestra sobre la partitura pero no se evalúa al practicar.

## 12. Secciones y metadatos de práctica

- `sections`: `[{"name": "Estrofa", "from": 1, "to": 8}]` (máximo 40). Permiten practicar por partes; con repeticiones expandidas, Oído las sitúa en el recorrido real.
- `level`: 0 iniciación · 1 dos manos sencillo · 2 acompañamiento con acordes · 3 avanzado.
- `freeEnding: true`: en formatos 1–2, conserva la regla antigua: un único acorde mayor o menor que ocupa el compás final. En **formato 3**, el último ataque del último compás puede aparecer después de otras figuras y dejar silencios escritos hasta la barra; el acorde puede tener dos o más clases de altura (incluidos acordes suspendidos o extendidos). El modelo reproduce la voicing escrita; la práctica permite inversiones y duplicaciones, pero no alturas ajenas al conjunto. En dos manos se requieren las clases de altura de los ataques obligatorios; en una mano basta una de ellas. Los tonos opcionales pueden omitirse.
- `notes`: observaciones para el estudiante (máximo 600 caracteres). No es el informe de transcripción.
- `id`: no lo incluyas en transcripciones nuevas; Oído lo asigna.

## 13. Compatibilidad y versionado

- **Formato 1**: el de las canciones sin campo `format`. Oído lo seguirá leyendo exactamente igual.
- **Formato 2**: añade {{FUNCIONES_V2}}. Activar `"format": 2` cambia el valor por defecto de la práctica a «repeticiones expandidas».
- **Formato 3**: añade {{FUNCIONES_V3}}. También conserva todas las funciones de formato 2 y el recorrido expandido por defecto.
- Un archivo con un `format` mayor que el que entiende Oído se rechaza con un mensaje claro en vez de interpretarse a medias.
- Usa la versión más baja que represente fielmente la partitura: `"format": 2` para funciones v2 y `"format": 3` solo si necesitas una función v3; el auditor avisa si declaras una versión sin usarla.

## 14. Validación y auditoría

Con Node.js 18 o posterior (sin dependencias):

```
node oido-validar.mjs cancion.json              # valida y resume
node oido-validar.mjs cancion.json --estricto   # rechaza también campos desconocidos, incluso dentro de una indicación
node oido-validar.mjs cancion.json --listado    # además, listado compás a compás para cotejar con el PDF
node oido-validar.mjs cancion.json --json       # salida en JSON
node oido-validar.mjs ejemplos/*.json           # varios archivos
```

Código de salida: 0 válido, 1 no válido, 2 error de uso o lectura. El resultado indica la ubicación del error (compás, campo o línea y columna del JSON) y avisos de auditoría que **no** bloquean pero merecen revisión: saltos de octava sospechosos, extensiones imposibles para una mano, armaduras dudosas (muchas alteraciones accidentales iguales), compases sin sonido, campos desconocidos y metadatos ausentes.

Una clave duplicada invalida el archivo, incluso si se escribe con escapes. Los campos desconocidos se señalan por ruta, por ejemplo `tempoChanges[0].beet`. Confirma la lectura en la fuente antes de corregir. En modo normal Oído omite los campos desconocidos. En modo estricto debes resolverlos. Los demás avisos, como saltos grandes o alcance de una mano, requieren revisión musical.

La duración indicada excluye la cuenta de entrada. Usa el recorrido con repeticiones, los cambios y las curvas de tempo cuantificados y el modelo de calderones. El fraseo libre puede variar.

El **listado** muestra por compás el compás, la armadura, el número de ataques y los símbolos de cada voz: compáralo con el PDF compás a compás para detectar octavas, alteraciones y figuras erróneas.

### Transporte en la aplicación

El JSON debe conservar la tonalidad y las notas del arreglo original. No añadas un campo de transporte: **Canciones → Transportar** permite al estudiante cambiar de tonalidad o de semitonos sin reescribir el archivo. Esta transformación conserva el modo, transporta también modulaciones, alteraciones, cifrados, bajos y adornos, y se aplica por igual al dibujo, reproducción, práctica y acompañamiento. Las digitaciones originales permanecen y pueden no resultar ergonómicas; no se generan alternativas. El progreso se separa por intervalo y tonalidad; restaurar el original recupera sus datos anteriores.

## 15. Limitaciones reales

{{LIMITACIONES}}

## 16. Ejemplos

### 16.1 Ejemplos válidos incluidos en el kit

{{EJEMPLOS}}

### 16.2 Errores frecuentes (ejemplos inválidos)

Cada bloque es un archivo completo que el validador **rechaza**, con el motivo.

Compás que no suma (4/4 con solo tres negras):

```json invalido
{ "title": "Error", "key": "C", "time": [4, 4], "bpm": 80, "rh": "C4q D4q E4q | F4w", "lh": "C3w | F3w" }
```

Voces con distinto número de compases:

```json invalido
{ "title": "Error", "key": "C", "time": [4, 4], "bpm": 80, "rh": "C4w | D4w", "lh": "C3w" }
```

Función de formato 2 sin `"format": 2`:

```json invalido
{ "title": "Error", "key": "C", "time": [4, 4], "bpm": 80, "rh": "[C4 E4 G4]w/1x5", "lh": "C3w" }
```

Digitación con un número de dedos distinto del de notas:

```json invalido
{ "title": "Error", "key": "C", "time": [4, 4], "bpm": 80, "rh": "[C4 E4 G4]w/15", "lh": "C3w" }
```

Altura en notación latina u octava ausente:

```json invalido
{ "title": "Error", "key": "C", "time": [4, 4], "bpm": 80, "rh": "Do4w", "lh": "C3w" }
```

Casillas que no cubren todas las pasadas:

```json invalido
{ "format": 2, "title": "Error", "key": "C", "time": [4, 4], "bpm": 80, "rh": "C4w | D4w | E4w", "lh": "C3w | G2w | C3w",
  "repeats": [{ "from": 1, "to": 3, "times": 3, "explicitStart": false, "endings": [{ "from": 2, "to": 2, "passes": [1] }, { "from": 3, "to": 3, "passes": [3] }] }] }
```

D.S. sin segno:

```json invalido
{ "format": 2, "title": "Error", "key": "C", "time": [4, 4], "bpm": 80, "rh": "C4w | D4w", "lh": "C3w | G2w", "jumps": [{ "bar": 2, "kind": "ds" }] }
```

Cifrado no reconocible:

```json invalido
{ "title": "Error", "key": "C", "time": [4, 4], "bpm": 80, "rh": "C4w", "lh": "C3w", "chords": "Cxyz" }
```

Ligadura entre cabezas opcionales y obligatorias sin formato 3:

```json invalido
{ "format": 2, "title": "Error", "key": "C", "time": [2, 4], "bpm": 60, "rh": "(C4)q~ C4q", "lh": "C3h" }
```

Paréntesis editoriales sin formato 3:

```json invalido
{ "format": 2, "title": "Error", "key": "C", "time": [4, 4], "bpm": 80, "rh": "((E4))w", "lh": "C3w" }
```

## 17. Procedimiento recomendado de transcripción

1. Lee toda la partitura: título, autor, arreglista, tonalidad, compás, tempo, anacrusa, repeticiones, saltos y número de compases.
2. Transcribe compás a compás cada voz, con su figura, alteraciones absolutas y octava real (cuidado con claves cambiantes y líneas 8va).
3. Añade digitación, articulaciones, adornos, dinámicas, reguladores, ligaduras, pedal y cifrado **solo** si están impresos.
4. Declara la forma (`repeats`, `markers`, `jumps`) y comprueba el orden real resultante.
5. Valida con `oido-validar.mjs` y corrige hasta que no haya errores; revisa cada aviso.
6. Haz un **segundo cotejo independiente** con el listado (`--listado`) frente al PDF, compás a compás.
7. Entrega el JSON y un informe con lo dudoso, lo ausente y lo que no se pudo representar (compás, pulso, voz y elemento).
