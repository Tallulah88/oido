# Fase 13 — Tema claro, inversiones en progresiones y fallos de auditoría

Partida: `1389a84`. `data/progress.json` sigue sin ejercicios hechos, así que la elección se basa en huecos del producto y en una auditoría de código, no en datos de uso.

## 1. Tema claro, oscuro o del sistema

**Hueco.** La aplicación solo tenía tema oscuro e ignoraba la preferencia de Windows; en una habitación con luz diurna, junto a la partitura en papel, cansa más.

**Diseño.**

- Ajustes → Visualización → **Tema**: «Como el sistema» (por defecto), «Claro», «Oscuro». Con «Como el sistema» sigue `prefers-color-scheme` y cambia en vivo.
- `public/js/theme-boot.js` se carga de forma síncrona en `<head>` (la CSP no admite scripts en línea): aplica `data-theme` antes de pintar, sin parpadeo, y lee la preferencia guardada en `localStorage`. La preferencia también se guarda en el progreso (`settings.theme`) y se normaliza al cargar.
- Todos los colores de la interfaz pasan a variables CSS. La paleta clara oscurece acento y estados para cumplir contraste AA sobre blanco. La partitura (papel crema) y el teclado conservan sus colores en ambos temas; las marcas de acierto/fallo sobre el papel usan ahora tonos oscuros, lo que corrige también un contraste bajo que ya existía en el tema oscuro.

Comprobado con capturas en claro (1280 y 400 px) y oscuro de Inicio, Ajustes, Progreso, lecciones y lectura, sin errores de consola. Las pruebas E2E se ejecutan ahora en tema claro, el predeterminado del navegador automatizado.

## 2. Progresiones: nivel 6, inversiones

**Hueco.** En el ejercicio de progresiones el bajo era siempre la fundamental, lo que permitía acertar «nombrando» el acorde sin oír realmente la línea del bajo, y dejaba fuera los giros más frecuentes del repertorio (I–V⁶–I, ii⁶–V–I, I⁶₄–V–I).

**Diseño** (`public/js/exercises.js`):

- Código de acorde = fundamental + 12 × inversión (12 = I⁶, 19 = V⁶, 14 = ii⁶, 24 = I⁶₄). Los acordes en estado fundamental conservan su código, así que el progreso existente no cambia.
- Nivel 6 (modo mayor) con plantillas habituales: I–V⁶–I, I–ii⁶–V–I, I–I⁶–IV–V–I, I–IV–I⁶₄–V–I, I–I⁶–ii⁶–I⁶₄–V–I…
- La respuesta es la **nota real del bajo**. Tocar la fundamental de ii⁶ (Re) en lugar de su bajo (Fa) es un error, y la corrección lo explica («el bajo era Fa (ii⁶)»). Tocar Sol en lugar de Si en V⁶ se registra como confusión V⁶ → V.
- Conducción de voces: V⁶ no duplica la sensible (dobla la fundamental o la quinta); I⁶₄–V conserva el bajo y resuelve 6–5 y 4–3 por grado conjunto. V⁶–I se nombra cadencia imperfecta.
- Lecciones nuevas para I⁶, V⁶, ii⁶ e I⁶₄.
- `e2e.py` comprueba en la interfaz real que, en una pregunta con inversión, tocar la fundamental del acorde invertido muestra «✗ Acorde N: …; el bajo era …». Una captura manual anterior salió sin mensaje porque el guion respondía mientras la progresión aún sonaba; en esa fase la app ignora las notas a propósito, así que no era un fallo de la interfaz.

Justificación (verificada: Chenette 2021, *MTO* 27.2) y límites: fila «Inversiones en progresiones» de `RESEARCH.md`. La cita del título de Chenette en la fila de la fase 12 era incorrecta y se ha corregido.

## 3. Fallos confirmados por auditoría

Una auditoría de solo lectura reprodujo cuatro fallos; todos se han corregido:

| Fallo | Gravedad | Corrección | Prueba |
|---|---|---|---|
| Quitar la corrección «sala.wav.wav» (mostrada como «sala.wav») borraba otro archivo, «sala.wav», o daba 404. | Media | El cliente borra por el nombre de archivo guardado (`?file=`) y el servidor exige coincidencia exacta con un archivo de la carpeta. | `server.test.mjs` |
| Si el análisis de una corrección fallaba una vez (servidor reiniciándose), no se reintentaba hasta recargar. | Baja | El error se muestra y se reintenta en el siguiente repintado pasados 15 s. | Manual |
| Soltar una tecla del ordenador con Mayús pulsada («2» → «"») dejaba la nota colgada. | Baja | Las notas pulsadas se recuerdan por tecla física (`e.code`), no por carácter. | `e2e.py` |
| «Otras N» tras subir de nivel registraba el ámbito del nivel anterior. | Baja (datos) | `scopeStart` se actualiza junto con `levelStart`. | Revisión de código |

## Validación

`node --test`: 134/134. E2E (`e2e.py`, `e2e_pieces.py`, `e2e_recovery.py`) en Edge real: correctos, sin errores de consola.
