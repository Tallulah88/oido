# Fase 11 — Recuperación del sonido al encender el piano

Partida: `733f5dd`. Sin uso nuevo registrado (`data/progress.json` sigue con 3 sesiones). El registro del servidor sí mostraba lo habitual en el uso diario: el piano se apaga (apagado automático) y el perfil en vivo reintenta cada 30 s («Chosen output missing/ambiguous»). Por eso elegí revisar qué pasa **al volver a encenderlo**, un recorrido de todos los días que ninguna prueba cubría y que nunca se ha medido con el piano físico.

## Defecto confirmado

**Hipótesis.** Al encender el piano aparecen por separado su puerto MIDI y su salida de audio USB. El reintento disparado por el MIDI puede fallar porque el audio aún no está; a esas alturas la espera ya está en el escalón de 30 s. El aviso posterior de Windows (`devicechange`) debía reintentar enseguida, pero:

1. `recoverSound()` **descartaba** cualquier petición que llegase mientras otra recuperación estaba en curso. Si el intento fallido aún no había respondido, el aviso de la salida nueva se perdía.
2. Aunque llegase, un nuevo fallo inmediato (Edge ve la salida antes de que el anfitrión pueda abrirla) volvía a esperar 30 s, porque el contador de fallos acumulaba toda la noche apagado.

**Reproducción** (`test/e2e_recovery.py`, Edge real y protocolo en vivo simulado; no suena nada). Se apaga el piano: desaparecen el flujo, la salida y el puerto MIDI. Se fuerza el escalón de 30 s y se enciende: primero el MIDI, después la salida. Se mide cuánto tarda en volver el motor en vivo:

| Escenario | Antes | Después |
|---|---|---|
| MIDI y audio a la vez | 0,01 s | 0,01 s |
| Audio 1 s después del MIDI | 1,5 s | 1,5 s |
| Audio 3 s después | 3,5 s | 3,5 s |
| Audio 1 s después; el intento fallido tarda 1,5 s en responder | **31,5 s** | 1,5 s |
| Ídem, el intento fallido tarda 3 s | **33 s** | 3,0 s |
| Edge ve la salida 1,5 s antes de que el anfitrión pueda abrirla | **31,5 s** | 6,5 s |

Mientras tanto, el modo de latencia estricta no monitoriza lo que se toca; en el modo normal suenan las muestras, con más latencia. En los casos sin solapamiento el código ya se recuperaba bien, así que el defecto depende de cuánto tarde el anfitrión real en rechazar una salida ausente. **Ese tiempo no lo he medido con el piano.**

## Corrección

- `recoverSound()` recuerda una petición llegada durante una recuperación y la ejecuta al terminar, anulando la espera pendiente. Las demás garantías no cambian: nunca cambia de motor a mitad de pregunta y pausa una sesión activa antes de reconfigurar.
- `sound.hardwareChanged()`: un puerto MIDI conectado o un `devicechange` es información nueva. Reintenta ya y devuelve la espera de un fallo posterior al escalón de 5 s, en vez de 30 s. No pone el contador a cero, para que la comprobación periódica (`upgradeDue`) siga reintentando.

## Comprobación

| Prueba | Resultado |
|---|---|
| `python test/e2e_recovery.py` sin la corrección | Falla: 31,5 / 33 / 31,5 s en los tres casos con solapamiento |
| `python test/e2e_recovery.py` con la corrección | Correcto: todos los casos ≤ 6,5 s, sin errores de consola |
| `npm test` | 122/122 |
| `python test/e2e.py`, `python test/e2e_pieces.py` | Correctos |

La primera versión de la reproducción usaba `time.sleep`, que en Playwright síncrono retiene las respuestas simuladas y falseaba los tiempos. Ahora espera con `page.wait_for_timeout`.

## Pendiente con el piano físico

Apagar el CLP-825 (o esperar a su apagado automático) con un perfil en vivo, encenderlo y anotar cuántos segundos tarda la píldora de sonido en volver a «En vivo». Debería ser unos pocos segundos. Si tarda más, el registro del servidor (`data\server.log`) muestra cada intento de configuración y su error.
