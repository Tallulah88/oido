# Continuar Oído

Aplicación personal local para Windows y Yamaha CLP-825; código en este repositorio, datos y recursos personales fuera de Git. No existe repositorio remoto configurado.

- Leer `README.md` y `docs\DECISIONS.md` antes de cambiar la arquitectura o afirmar resultados.
- Mantener **Shigeru Kawai SK-EX Warm original**; IR solo para altavoces. No confundir muestras corregidas con Pianoteq en vivo.
- Las preferencias de Pianoteq contienen licencias. No imprimir, copiar a documentación ni versionar sus valores. Usar `tools\prepare-pianoteq.ps1` y modo solo lectura.
- No adoptar, matar ni modificar procesos/canciones/configuraciones de otras aplicaciones. El servidor solo administra su Pianoteq con preferencias privadas.
- `npm test` es aislado. `python test\e2e.py` crea servidor, perfil y archivos temporales. No dirigir `--url` al servidor cotidiano.
- `test\hardware.py` es opcional, usa el servidor :8765 y termina una vez el proceso privado identificado. No significa validación de tecla física ni de latencia audible.
- `test\rendering.py` usa una biblioteca temporal; el render completo requiere cerrar Oído y conserva la biblioteca anterior.
- Las revisiones de progreso son tokens de contenido, no enteros. Preservar borradores offline, rechazar conflictos y mantener las copias originales.
- Validar cancelaciones y cambios rápidos: no puntuar preguntas interrumpidas ni permitir que una introducción/temporizador antiguo altere otra sesión.
- Diferenciar ayuda, preparación inmediata y retención; no volver a introducir un umbral motor obligatorio como medida de dominio auditivo.
- Al terminar, cerrar servidores y pestañas temporales. El lanzador cotidiano usa autoapagado.
