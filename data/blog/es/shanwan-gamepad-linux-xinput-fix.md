---
title: Haz que el mando G-Lab K-Pad Thorium (ShanWan ZD-V+) funcione como mando de Xbox en Linux
date: 2026-11-22
summary: Un mando alámbrico de 20 € atascado en un "modo Android" degradado en Linux parecía un problema de controlador ausente. Una captura con usbmon reveló un error en el descriptor del firmware, y la solución real era mantener pulsada la X al conectarlo. Ahora Amazon Luna funciona correctamente.
tags:
  - Linux
  - USB
  - HID
  - Kernel
  - Reverse Engineering
---

Compré un G-Lab K-Pad Thorium, un mando alámbrico de 20 € como máximo. En Windows aparece como mando de Xbox si mantienes pulsado el botón Home. En Linux funcionaba a medias: sin vibración, asignaciones extrañas y el LED de modo atascado en "Android", lo que impedía que funcionara correctamente en Amazon Luna. Mantener pulsado el botón de modo (Home) no servía de nada. El consejo habitual para mandos así es "escribe un controlador", pero no hizo falta.

## Qué es realmente el hardware

G-Lab no fabrica el mando. La descarga oficial del "controlador" es un paquete InstallShield que escribe claves de registro de DirectInput e instala dos DLL de force feedback. Sus cadenas revelan el verdadero fabricante (OEM): ShanWan, modelo BM-575S, fabricante USB `2563`. El Thorium es un ShanWan ZD-V+ en una caja francesa, y la web no menciona Linux como sistema operativo compatible oficialmente.

## Qué ve Linux

dmesg cuenta la historia en tres líneas:

```text
usb 3-2: New USB device found, idVendor=2563, idProduct=0575   (PS3/PC Gamepad)
usbhid 3-2:1.0: can't add hid device: -110
usb 3-2: New USB device found, idVendor=2563, idProduct=0526   (Android Gamepad)
```

El mando arranca en modo PC. La sonda HID agota el tiempo de espera. El firmware concluye que el host está roto, se desconecta y vuelve a enumerarse en modo Android. Ese es el modo degradado: su descriptor HID no incluye ningún informe de vibración, los gatillos aparecen como ejes "gas" y "brake", y el botón home se convierte en una tecla del teclado. Una vez que cae en ese modo, ninguna pulsación de botón lo devuelve. Volver a enchufarlo solo provoca que vuelva a él.

La ArchWiki documenta exactamente este modo alternativo para otras revisiones de ShanWan y prescribe parámetros de arranque `usbcore.quirks`. Los añadí, comprobé que estaban activos y observé el mismo fallo. Revisión equivocada, solución equivocada.

## La prueba definitiva

Cargué `usbmon` y capturé el bus durante una reconexión. La enumeración en modo PC es limpia hasta que se solicita el descriptor del informe:

- El descriptor de configuración anuncia un descriptor de informe HID de **137 bytes**.
- El dispositivo devuelve **97 bytes**, con estado de éxito de USB.
- El `usbhid` de Linux trata las lecturas cortas como fallos y reintenta, cuatro veces.
- Alrededor de cinco segundos después, el mando se rinde y se desconecta. Los reintentos mueren con él.

Es un error del firmware: la longitud anunciada no coincide con lo que el mando devuelve. Windows acepta evidentemente los 97 bytes y sigue adelante. Linux insiste en 137 y el temporizador de paciencia del mando se agota durante los reintentos. El `-110` nunca fue un controlador ausente. Era una carrera entre un bucle de reintentos y un tiempo de espera del firmware.

## En busca del modo sano

En Windows el mando se presenta como controlador de Xbox One, así que el firmware tiene una personalidad XInput funcional. El controlador `xpad` del kernel ya habla ese protocolo, incluida la vibración, y en Arch es un módulo cargable. La pregunta pasó a ser: ¿cómo decide el mando qué personalidad mostrar?

Primera sospecha: Windows pide a cada dispositivo el descriptor de cadena `0xEE` (el descriptor de sistema operativo "MSFT100"). Linux nunca lo hace. Si el mando usaba esa consulta para detectar Windows, podría replicarla. Una pequeña sonda con libusb obtuvo una respuesta vacía. Hipótesis descartada.

Luego estaban los botones. Un registro anterior mostraba que una pulsación larga de Home provocaba una reenumeración USB completa, así que los botones llegan claramente a la lógica de modo. Probé a mantener pulsados los botones **mientras lo enchufaba**:

- **Nada, Home o A**: modo PC y después el modo alternativo habitual.
- **B**: modo Android, directamente.
- **X**: modo Xbox 360, `045e:028e`.

X fuerza XInput. El mando se enumera como controlador de Microsoft Xbox 360 (la cadena del fabricante sigue diciendo SHANWAN), `xpad` se enlaza al instante y el dispositivo expone ambos sticks, gatillos analógicos independientes, el botón guide y force feedback. Sin modo alternativo ni errores.

## La solución

Mantén pulsada la X mientras enchufas el mando. Sigue pulsándola unos segundos. Esa es toda la solución. Sin controlador, sin parche del kernel y sin archivo de configuración. Los quirks que añadí por el camino son innecesarios y se pueden eliminar.
