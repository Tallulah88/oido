# Continuar Oído

Aplicación personal local para Windows y Yamaha CLP-825; código en este repositorio, datos y recursos personales fuera de Git. No existe repositorio remoto configurado.

- Leer `README.md`, `docs\DECISIONS.md` y `docs\PHASE3.md` antes de cambiar la arquitectura o afirmar resultados.
- Mantener **Shigeru Kawai SK-EX Warm original**; IR solo para altavoces. Auriculares: standalone privado TOPPING ASIO. Altavoces: host VST3 propio + IR seleccionada, WASAPI compartido; muestras como alternativa explícita.
- Las preferencias de Pianoteq contienen licencias. No imprimir, copiar a documentación ni versionar sus valores. Usar `tools\prepare-pianoteq.ps1` y modo solo lectura.
- No adoptar, matar ni modificar procesos/canciones/configuraciones de otras aplicaciones. El servidor administra solo su standalone privado y su árbol JSONL `lib\live-host.mjs` → `tools\live-host.py`. Esperar cierre completo al cambiar de motor.
- `npm test` es aislado. `python test\e2e.py` crea servidor, perfil y archivos temporales. No dirigir `--url` al servidor cotidiano.
- `test\hardware.py` es opcional, usa el servidor :8765 y termina una vez el proceso privado identificado. No significa validación de tecla física ni de latencia audible.
- `test\rendering.py` usa una biblioteca temporal; el render completo requiere cerrar Oído y conserva la biblioteca anterior.
- Las revisiones de progreso son tokens de contenido, no enteros. Preservar borradores offline, rechazar conflictos y mantener las copias originales.
- Validar cancelaciones y cambios rápidos: no puntuar preguntas interrumpidas ni permitir que una introducción/temporizador antiguo altere otra sesión.
- Diferenciar ayuda, preparación inmediata y retención; no volver a introducir un umbral motor obligatorio como medida de dominio auditivo.
- Preparación y evidencia deben conservar el contexto (tonalidad, modalidad, registro, longitud). Registrar exposición también si se abandona o repite una pregunta; no inventar retención del historial anterior.
- `node tools\mutation-check.mjs` modifica solo copias temporales. `python test\soak.py` usa Web Audio real con eventos simulados: no ejecutarlo durante mediciones de endpoints ni llamarlo prueba humana de larga duración.
- El diagnóstico MIDI real no incluye `simulate()`. Nunca usar sus timestamps, un RPC o el tamaño del búfer como latencia audible.
- Entornos Python y presets/estados privados del experimento `tools\live-*` están excluidos de Git. Revisar nombres de archivos antes de añadir cambios.
- El snapshot Warm está en `%LOCALAPPDATA%\Oido\runtime\live-warm`; puede contener licencias. Verifica hash, versión y 2.297 parámetros nativos. No imprimirlo ni reconstruirlo cambiando el default del usuario automáticamente.
- El host en vivo protege contra escritura las preferencias originales mientras está activo. Antes de abrir/editar otra instancia musical, usar muestras/auriculares o cerrar Oído y esperar su autoapagado. Un snapshot incompatible debe fallar explícitamente.
- El directo usa IR finita a 44,1 kHz, completa y con escala compensada; `irPath=""` significa bypass explícito. No sustituir el filtro seleccionado ni remuestrear sin investigar/validar primero.
- `liveEvents()` transmite cada par original on/off; no reutilizar el resultado ya contado de `schedule()`. Los guiones cuentan solapamientos; un reataque MIDI vivo sigue siendo una tecla pulsada. El teclado virtual usa canal 15, separado del guion.
- `tools\live-env\Scripts\python.exe test\live-dsp.py` y `tools\live-probe.py` validan DSP/modelo real sin salida física. `test\live-integration.py --seconds 120` abre audio real y requiere exclusividad de pruebas sonoras. No solaparlo con Edge/soak ni sobrescribir un informe anterior que aún necesite conservarse.
- Al terminar, cerrar servidores y pestañas temporales. El lanzador cotidiano usa autoapagado.
