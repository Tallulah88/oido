# Fase 12 — Armonía funcional, frecuencia recuperable y portada centrada

Partida: `5be563b`. `data/progress.json` sigue sin ejercicios hechos, así que la elección se basa en huecos del producto y en el registro del servidor, no en datos de uso.

## 1. Nuevo ejercicio: «Progresiones y cadencias»

**Hueco.** Oído entrenaba grados sueltos, intervalos, acordes aislados y melodías, pero no **funciones armónicas en contexto**, que es lo que más se usa al acompañar, armonizar o reconocer cadencias en una partitura.

**Diseño** (`public/js/exercises.js`, `progressions`):

- Cadencia de contexto → progresión de 3–4 acordes en posición cercana, con el bajo destacado (más fuerte y separado).
- Respuesta: tocar **el bajo de cada acorde en orden**, en cualquier octava (se evalúa la clase de nota relativa a la tónica).
- Niveles acumulativos: 1. I–V · 2. +IV · 3. +vi · 4. +ii · 5. menor (i, iv, V, VI). El elemento que se practica es una función; las plantillas que lo contienen se eligen solo entre las del vocabulario del nivel.
- Corrección: acorde N tocado frente al esperado, en números romanos y nombres de nota, el nombre de la cadencia final y, al revelar, la progresión seguida del bajo solo.
- Lecciones: explicación breve de cada función y su cadencia típica, con teclado clicable.
- Integrado en el plan diario (tras Acordes), el ámbito de práctica, Progreso (posición del primer error como «acorde N») y los atajos y pedales habituales.

Justificación y límites: véase la fila «Progresiones y cadencias» en `RESEARCH.md`.

Pruebas: `test/progressions.test.mjs` (plantillas, voces, evaluación, cambio de modo, lecciones, plan) y un bloque nuevo en `test/e2e.py` (lección, acierto en otra octava, fallo localizado, revelación y confirmación).

## 2. Frecuencia de muestreo elegida a mano y rechazada

**Defecto confirmado** en `server.log`: elegir 48 kHz en Yamaha ASIO (solo admite 44,1 kHz) dejaba la salida **sin sonido** hasta pulsar Detectar. Ahora, si la frecuencia que se estaba usando funcionaba y la nueva falla, Oído vuelve a la anterior y lo explica en el aviso de sonido. Ya ocurría así con la frecuencia alineada a la corrección; ambos casos comparten `settleAlignedRate`. `test/e2e_recovery.py` cubre el caso.

## 3. Portada centrada

Ajustes y Progreso usaban una columna centrada y la portada quedaba alineada a la izquierda en pantallas anchas. Ahora todas comparten el mismo ancho máximo centrado (1100 px); en móvil no cambia nada.
