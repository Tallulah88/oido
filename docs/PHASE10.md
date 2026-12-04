# Fase 10 — Revisión crítica de la fase 9

Partida: `9ed091e` (fase 9). Alcance elegido de forma autónoma: revisar mis propios cambios de la fase 9 en busca de efectos secundarios, sin añadir capacidades. No hay uso nuevo registrado desde la entrega anterior (`data/progress.json` sigue con 3 sesiones), así que la revisión parte del código.

## 1. La comprobación de retención reproducía otra pieza (defecto introducido en la fase 9)

**Mecanismo.** Una vez por sesión, `pieceSeed` repite la semilla de una pieza tocada hace al menos `DELAYED_GAP` para medir qué se recuerda otro día, y `trialKind` clasifica la lectura como `delayed` porque la variante (`s<semilla>`) ya se vio. La corrección del registro de la clave de sol (`centredRange`, fase 9) cambió lo que el generador produce con la misma semilla. Por eso, tras actualizar, la «misma pieza otro día» era en realidad una pieza nueva. Se registraba como retención y contaminaba justo la evidencia que distingue retención de transferencia.

**Evidencia.** Se generaron 200 semillas por nivel con `214a70c` (en un worktree temporal) y con el árbol actual, y se compararon las piezas:

| Nivel | Piezas distintas con la misma semilla |
|---|---|
| Lectura 4 | 0 / 200 |
| Lectura 5 | 154 / 200 |
| Lectura 6 | 140 / 200 |
| Lectura 7 | 180 / 200 |
| Ritmo (frases) | 0 / 200 |

**Corrección.**
- `pieces.js` define `PIECE_GEN` (revisión del generador por tipo: lectura 2, ritmo 1).
- La variante incluye la revisión cuando no es la 1: `s<semilla>g<rev>`. Así, los registros antiguos de ritmo (`s<semilla>`) siguen siendo válidos.
- `variantSeed` solo devuelve una semilla reproducible si la revisión coincide, y `pieceSeed` ignora las demás.
- Las lecturas antiguas no se borran ni se reinterpretan: quedan como historial. Una pieza reconstruida con la misma semilla cuenta como `transfer`, que es lo que realmente es.

**Regresiones.**
- `piece-session.test.mjs`: una semilla de revisión antigua no se repite, y su reconstrucción se clasifica como transferencia.
- `pieces.test.mjs`: una huella FNV-1a de la salida del generador (25 semillas en varios niveles de lectura y ritmo) junto a `PIECE_GEN`. Cualquier cambio futuro en la salida del generador hace fallar esta prueba hasta que se incremente la revisión y se actualice la huella.
- `tools/mutation-check.mjs`: nueva mutación «replaying a seed from an older generator», detectada.

## 2. «Siguiente paso: practica el compás N» sin botón para hacerlo

Una lectura superada con un error localizado mostraba como siguiente paso practicar ese compás, pero el botón solo aparecía en tomas no superadas. Ahora «Practicar compás N» se ofrece siempre que hay un compás localizado.
- Es la acción principal (Enter o pedal) solo si la toma no se superó.
- Tras superar la toma, Enter sigue llevando a «Siguiente», para no frenar a quien avanza.

`e2e_pieces.py` lo comprueba en Edge tras la lectura con una altura equivocada.

## Comprobación

| Prueba | Resultado |
|---|---|
| `npm test` | 122/122 |
| `node tools/mutation-check.mjs` | 21/21 mutaciones detectadas |
| `python test/e2e_pieces.py` | Correcto (Edge real, MIDI simulado) |
| `python test/e2e.py` | Correcto (Edge real, MIDI simulado) |
| `npm test` en clon limpio desde GitHub | Correcto |

Todo lo anterior es simulado o digital; no hubo prueba con el piano físico.

## Límites abiertos

- Las fases 8–10 siguen sin prueba con el piano físico ni con uso humano real.
- No está verificada en hardware la recuperación tras el apagado automático del piano.
- El VST en vivo sigue fijado al preset Warm.
- No se ha medido con personas la ventana adaptativa de acordes (40–90 ms) con arpegiados muy marcados a tempo rápido.
