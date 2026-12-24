---
title: Cifrar secretos con systemd-creds, TPM2 y Secure Boot
date: 2026-12-22
summary: Los secretos en Linux suelen acabar en archivos env o unit en texto plano. systemd-creds los cifra en reposo, sellados al TPM2 y, opcionalmente, a los PCR de Secure Boot. Configura Secure Boot con sbctl, vincula las credenciales a él y pásalas a las unidades de systemd solo cuando arranca un servicio.
tags:
  - Linux
  - systemd
  - TPM
  - Secure Boot
  - sbctl
  - Security
---

La mayoría de los servicios siguen obteniendo sus secretos de un archivo en texto plano: `/etc/restic/env`, un `EnvironmentFile=` en la unidad o, peor aún, incrustados en la imagen de un contenedor. Los permisos mantienen fuera a otros usuarios, pero el secreto sigue estando en copias de seguridad, instantáneas de disco y repositorios de configuración. Un disco robado lo expone todo.

`systemd-creds` adopta un enfoque distinto. Cifra una credencial con AES256-GCM usando una clave derivada del chip TPM2 de la máquina, de un archivo solo accesible por root en la instalación del SO, o de ambos. El texto cifrado se puede guardar sin problema en `/etc`, copias de seguridad y gestión de configuración. systemd lo descifra cuando arranca una unidad y entrega al servicio un archivo de solo lectura en un directorio respaldado en memoria.

El cifrado con TPM por sí solo no está vinculado a tu cadena de arranque. A menos que añadas una política de PCR, cualquier SO arrancado en esa misma máquina puede pedir al TPM que descifre la credencial. Ahí es donde entra Secure Boot: firma tu cadena de arranque, vincula la credencial a la política de Secure Boot en PCR 7 y, opcionalmente, fija la imagen de kernel unificada (UKI) exacta mediante PCR 11 o una política de PCR firmada.

Este tutorial sigue mi configuración: Arch Linux, systemd-boot con una UKI, `sbctl` para Secure Boot y systemd 262. Las partes de systemd-creds funcionan en cualquier distribución con systemd 250+; solo hay que adaptar los pasos de arranque y UKI. Los comandos que tocan `/etc`, variables EFI o dispositivos TPM necesitan root.

## Configurar Secure Boot con sbctl

`sbctl` crea tu propia Platform Key, KEK y claves db, las inscribe en el firmware, firma binarios EFI y recuerda los archivos firmados para volver a firmarlos tras las actualizaciones.

Empieza comprobando qué tiene la máquina actualmente:

```bash
bootctl status
sbctl status
systemd-analyze has-tpm2
```

`bootctl status` debería mostrar el firmware UEFI, `TPM2 Support: yes` y que estás arrancando una UKI desde `/EFI/Linux/`. `sbctl status` muestra el estado de Secure Boot y Setup Mode. `systemd-analyze has-tpm2` debería imprimir `yes` seguido de las funciones de TPM disponibles.

Antes de tocar las claves: ten a mano un USB de rescate, asegúrate de que puedes entrar en la configuración del firmware y desactivar Secure Boot, y haz copia de seguridad de las claves después de crearlas. Si la máquina tiene Windows con BitLocker, guarda la clave de recuperación de BitLocker. Si root se desbloquea mediante una política TPM2 con PCR 7, reemplazar las claves de Secure Boot cambia PCR 7, así que tendrás que volver a inscribir la clave de LUKS después.

### Inscribir tus propias claves

Reinicia y entra en la configuración del firmware, borra las claves de Secure Boot existentes o elige la opción de entrar en Setup Mode. En algunas placas esto se llama "Reset to Setup Mode" o "Delete all Secure Boot variables". Después reinicia y comprueba:

```bash
sbctl status
```

Debería informar de `Setup Mode: Enabled` y `Secure Boot: Disabled`. Ahora crea e inscribe las claves:

```bash
sudo sbctl create-keys
sudo sbctl enroll-keys --microsoft --firmware-builtin
```

`create-keys` escribe las claves PK, KEK y db en `/var/lib/sbctl/keys`. Copia ese directorio a algún lugar seguro, cifrado y sin conexión si es posible. Necesitas esas claves para firmar futuros kernels y actualizaciones del gestor de arranque, y perderlas implica inscribir un conjunto nuevo.

Ambos flags son opcionales. `--microsoft` añade los certificados UEFI de Microsoft a los almacenes de confianza, y `--firmware-builtin` copia los certificados OEM de los valores predeterminados del firmware. El comando anterior conserva ambos, que es la opción conservadora. Sin ellos, solo se confía en tu clave, así que cualquier cosa firmada por Microsoft o el OEM puede fallar la validación: option ROMs (firmware de GPU, ROMs de arranque de red, controladoras RAID, docks) que el firmware ejecuta antes de que arranque Linux, un arranque dual con Windows y algunas actualizaciones de firmware o herramientas de recuperación del fabricante. Los controladores del kernel como `amdgpu` o `i915` no dependen de esos certificados; se cargan después de que el kernel haya arrancado.

Omitir ambos flags da un modelo de confianza más estricto. Si no tienes Windows, ni una GPU dedicada que dependa de su option ROM para mostrar imagen, y las actualizaciones de firmware funcionan solo con tus claves, está bien. Un punto intermedio es `--microsoft` por sí solo, o inscribir hashes individuales de option ROMs del registro de eventos del TPM.

En algunos firmwares, los archivos efivar existentes son inmutables y sbctl se niega a sobrescribirlos. Imprime las rutas, y `chattr -i` en esos archivos permite continuar la inscripción. Eso es independiente de los flags anteriores; solo aparece cuando el firmware conserva la KEK o db antigua tras entrar en Setup Mode.

### Firmar la cadena de arranque

La UKI contiene el kernel y el initrd, así que fírmala y guárdala en la base de datos de sbctl:

```bash
sudo sbctl sign -s /boot/EFI/Linux/arch-linux.efi
```

Si tienes una UKI de respaldo o más kernels, fírmalos también. El paquete `sbctl` incluye un hook de pacman (`zz-sbctl.hook`) que ejecuta `sbctl sign-all` cuando las actualizaciones tocan kernels, binarios EFI o `/boot`, y vuelve a firmar las UKIs reconstruidas tras una actualización del kernel.

systemd-boot también es un binario EFI y necesita una firma válida. Firmar directamente la copia en la ESP deja de ser válida cuando `systemd-boot-update.service` la reemplaza, así que firma la copia en `/usr/lib` y deja que bootctl copie la versión firmada:

```bash
sudo sbctl sign -s \
  -o /usr/lib/systemd/boot/efi/systemd-bootx64.efi.signed \
  /usr/lib/systemd/boot/efi/systemd-bootx64.efi
sudo bootctl update
sudo systemctl enable --now systemd-boot-update.service
```

En Arch, `systemd-boot-update.service` suele estar habilitado ya. Ejecuta `bootctl update` al arrancar, lo que copia el binario `.signed` a la ESP.

Si hay otras herramientas EFI en la ESP, como memtest o un shell EFI, fírmalas también. Después verifica:

```bash
sudo sbctl verify
```

Cada archivo que forme parte de la ruta de arranque debería aparecer como firmado. El hook de pacman solo se ejecuta en transacciones de paquetes. Si ejecutas `sudo mkinitcpio -P` manualmente, ejecuta tú mismo `sudo sbctl sign-all`.

### Activar Secure Boot

Reinicia, entra en la configuración del firmware y activa Secure Boot, luego arranca con normalidad. Después:

```bash
sbctl status
bootctl status
```

`sbctl status` debería mostrar `Setup Mode: Disabled` y `Secure Boot: Enabled`. `bootctl status` debería decir `Secure Boot: enabled (user)` y `Measured UKI: yes`. Si la máquina no arranca, desactiva Secure Boot en la configuración del firmware y restaura las claves anteriores; para eso está el USB de rescate.

## Cómo funciona systemd-creds

Las credenciales cifradas se producen con `systemd-creds encrypt`. La salida es texto cifrado codificado en Base64, autenticado además de cifrado. El nombre de la credencial también va incrustado, así que una credencial cifrada como `restic-password` no se puede renombrar y usar como `api-token`.

Qué clave protege el texto cifrado se elige con `--with-key=`:

- `host` usa `/var/lib/systemd/credential.secret`, una clave aleatoria solo accesible por root en la instalación del SO. Funciona sin TPM, pero una copia completa del disco y de ese archivo se puede descifrar en otro lugar.
- `tpm2` deriva la clave dentro del chip TPM2 y la sella a la clave raíz de almacenamiento del TPM. La credencial solo se puede descifrar en esa máquina y no hace falta ninguna clave de host. También es el modo usable desde el initrd.
- `host+tpm2`, o `auto` (el valor predeterminado), requiere tanto el TPM como la instalación local. En un sistema típico con TPM y `/var` persistente, `auto` elige este modo.

Ninguno de esos modos vincula el descifrado al estado de arranque por defecto. La opción `--tpm2-pcrs=` es la que hace eso. Sin ella, la parte del TPM se desella sin comprobaciones de PCR: cualquier SO arrancado en la máquina puede usar el TPM y, con acceso a la clave de host, descifrar la credencial.

Los PCR son los registros de medición del TPM. Los relevantes aquí son PCR 7, que contiene la política de Secure Boot (estado habilitado y las claves PK, KEK y db/dbx inscritas), y PCR 11, donde systemd-stub mide el kernel, el initrd, la línea de comandos y otras secciones de la UKI. Añade `--tpm2-pcrs=7` para vincular el descifrado a que Secure Boot siga activado con tus claves. Añade PCR 11 para vincularlo a la UKI exacta arrancada.

Cada reconstrucción del kernel o del initrd cambia PCR 11. Los valores fijos (`--tpm2-pcrs=7+11`) implican volver a cifrar cada secreto tras cada actualización del kernel. Para las UKIs, una política de PCR firmada resuelve eso: la UKI lleva una firma de sus valores esperados de PCR 11 firmada con una clave de PCR aparte, y systemd-creds acepta cualquier medición con una firma válida de la clave pública que se le dio. La UKI arrancada puede cambiar tras una actualización mientras la clave pública sigue siendo la misma.

Puedes inspeccionar los valores actuales y los nombres de los PCR con:

```bash
systemd-analyze pcrs
```

## Cifrar un secreto

Crea el almacén de credenciales cifradas y cifra un secreto sin escribir el texto plano en disco:

```bash
sudo install -d -m 0700 /etc/credstore.encrypted
umask 077
systemd-ask-password -n "Restic password: " | \
  sudo systemd-creds encrypt --name=restic-password \
    --with-key=auto --tpm2-pcrs=7 \
    - /etc/credstore.encrypted/restic-password
```

No hace falta ejecutar `sudo systemd-creds setup` primero; la clave de host se crea a demanda la primera vez que una credencial la necesita. El comando anterior lee la contraseña de la terminal, la cifra como la credencial `restic-password` y escribe el texto cifrado en el archivo del mismo nombre. El argumento `--tpm2-pcrs=7` vincula la política del TPM al estado de Secure Boot. Sin él, desactivar Secure Boot o arrancar otro SO no impediría el descifrado.

Verifica que se descifra en el sistema actual, arrancado correctamente:

```bash
sudo systemd-creds decrypt /etc/credstore.encrypted/restic-password
```

Esto imprime el texto plano en tu terminal, así que limpia la pantalla si te importa. También puedes probarlo tal como lo usará una unidad:

```bash
sudo systemd-run --pipe --wait \
  -p LoadCredentialEncrypted=restic-password:/etc/credstore.encrypted/restic-password \
  systemd-creds cat restic-password
```

Si arrancas sin Secure Boot o con claves de Secure Boot distintas, ambos comandos deberían fallar porque PCR 7 ya no coincide. Si alguno sigue funcionando, el vínculo con PCR no está funcionando como se espera.

### Opcional: fijar la UKI sin romperse en las actualizaciones

Omite esta sección si basta con vincularlo a PCR 7. Para exigir además una UKI construida por ti, añade una política de PCR firmada sobre PCR 11. En Arch, instala `systemd-ukify`. mkinitcpio transfiere automáticamente la creación de la UKI a ukify cuando está instalado y le pasa `/etc/kernel/uki.conf`.

Genera un par de claves de firma de PCR aparte:

```bash
sudo ukify genkey \
  --pcr-private-key=/etc/systemd/tpm2-pcr-private-key.pem \
  --pcr-public-key=/etc/systemd/tpm2-pcr-public-key.pem
```

Añade la política de firma a `/etc/kernel/uki.conf`:

```ini
[UKI]
PCRPKey=/etc/systemd/tpm2-pcr-public-key.pem

[PCRSignature:system]
PCRPrivateKey=/etc/systemd/tpm2-pcr-private-key.pem
PCRPublicKey=/etc/systemd/tpm2-pcr-public-key.pem
```

No definas `SecureBootPrivateKey` ni `SecureBootCertificate` en este archivo cuando uses `sbctl`; sbctl firma la UKI terminada con su propia clave db. Reconstruye y vuelve a firmar, luego comprueba que la UKI contiene las secciones de política:

```bash
sudo mkinitcpio -P
sudo sbctl sign-all
ukify inspect /boot/EFI/Linux/arch-linux.efi
```

La salida debería listar las secciones `.pcrsig` y `.pcrpkey`. Esas secciones hacen que systemd-stub coloque la firma y la clave pública en `/run/systemd/tpm2-pcr-signature.json` y `/run/systemd/tpm2-pcr-public-key.pem` al arrancar.

Vuelve a cifrar la credencial con la política firmada y PCR 7:

```bash
systemd-ask-password -n "Restic password: " | \
  sudo systemd-creds encrypt --name=restic-password \
    --with-key=auto --tpm2-pcrs=7 \
    --tpm2-public-key=/etc/systemd/tpm2-pcr-public-key.pem \
    --tpm2-public-key-pcrs=11 \
    - /etc/credstore.encrypted/restic-password
```

Si la clave pública está en la ruta predeterminada `/etc/systemd/tpm2-pcr-public-key.pem`, systemd la encuentra automáticamente, y PCR 11 es el valor predeterminado para las políticas firmadas.

La clave privada del PCR es ahora tan sensible como las claves de sbctl. Cualquiera que la tenga puede firmar mediciones de una UKI modificada y desbloquear la credencial. Mantenla legible solo por root, haz copia de seguridad junto con las claves de sbctl o muévela a un token de hardware usando el soporte de proveedor de firma OpenSSL de ukify.

## Pasar credenciales a una unidad de systemd

En una unidad, carga la credencial cifrada con `LoadCredentialEncrypted=` en la sección `[Service]`. systemd la descifra como gestor (root), luego crea una copia de solo lectura y respaldada en memoria para el proceso del servicio, propiedad del usuario del servicio con modo `0400`, expuesta en `$CREDENTIALS_DIRECTORY/<name>`. El directorio se elimina cuando el servicio se detiene. El servicio nunca necesita acceder al TPM, a la clave de host ni al texto cifrado.

Aquí hay una unidad de copia de seguridad con restic que recibe la contraseña y el repositorio como credenciales separadas. Cifra la URL del repositorio con el mismo comando bajo el nombre `restic-repository`.

```ini
[Unit]
Description=Encrypted Restic backup
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
User=backup
LoadCredentialEncrypted=restic-password:/etc/credstore.encrypted/restic-password
LoadCredentialEncrypted=restic-repository:/etc/credstore.encrypted/restic-repository
Environment=RESTIC_PASSWORD_FILE=%d/restic-password
Environment=RESTIC_REPOSITORY_FILE=%d/restic-repository
Environment=XDG_CACHE_HOME=/var/cache/restic
CacheDirectory=restic
ExecStart=/usr/bin/restic backup /home /etc
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
NoNewPrivileges=yes
CapabilityBoundingSet=
```

`%d` se expande al directorio de credenciales, así que a los programas solo hay que indicarles la ruta de cada archivo. En un script, usa `$CREDENTIALS_DIRECTORY` en su lugar. Restic lee las rutas desde sus variables de entorno `_FILE`.

La forma explícita `name:/path` hace que la unidad falle si falta el archivo cifrado. También existe una forma abreviada, `LoadCredentialEncrypted=restic-password`, que busca un archivo con ese nombre en `/etc/credstore.encrypted/`, `/run/credstore.encrypted/` y `/usr/lib/credstore.encrypted/`. Es cómoda, pero una credencial ausente ahí no es fatal, así que para secretos sin los que la unidad no puede funcionar, la ruta explícita es más segura.

Para un solo secreto y una unidad pequeña, `SetCredentialEncrypted=` incrusta el texto cifrado directamente en el archivo de la unidad:

```bash
systemd-ask-password -n "API token: " | \
  sudo systemd-creds encrypt --name=api-token \
    --with-key=auto --tpm2-pcrs=7 -p - -
```

Pega la línea `SetCredentialEncrypted=api-token: ...` resultante en `[Service]`. Los archivos de unidad son legibles por todo el mundo, pero el texto cifrado se puede exponer ahí sin riesgo; sigue vinculado a la máquina, al TPM y al nombre de la credencial. La desventaja es que el archivo de unidad y sus diffs se llenan de Base64, así que para varios secretos o secretos que rotan con frecuencia los archivos `LoadCredentialEncrypted=` separados son más fáciles de gestionar.

Si un secreto se usa en una unidad de usuario, cífralo con `--user` (o `--uid=`) y colócalo en `~/.config/credstore.encrypted/`. Las credenciales cifradas para el gestor del sistema no las puede descifrar un gestor de usuario, y viceversa.

Para probar una unidad, recarga systemd y arráncala:

```bash
sudo systemctl daemon-reload
sudo systemctl start restic-backup.service
sudo journalctl -u restic-backup.service
```

Dentro de un servicio en ejecución, `systemd-creds list` muestra el nombre, tamaño y estado del almacén de respaldo de cada credencial (`secure` significa respaldado en memoria). `systemd-creds cat <name>` imprime su contenido ahí, lo que resulta útil para depurar un script envoltorio sin tocar el archivo cifrado en disco.

Comprueba la versión de systemd en servidores antiguos. systemd-creds llegó en la 250, el cifrado de credenciales de usuario en la 256, y la 262 fija las credenciales a la clave raíz de almacenamiento del TPM para defenderse de ataques de interposición al TPM.

## Contra qué protege esto

> **Esto protege los secretos en reposo. Un ladrón que robe el portátil entero aún puede arrancarlo con normalidad, así que el cifrado de disco y el control de acceso del firmware se encargan de ese caso.**

### Cubierto

- **Robo de disco y copias de seguridad sin conexión.** Los secretos en `/etc`, copias de seguridad, instantáneas y repositorios de configuración están cifrados. Un disco copiado a otra máquina no se puede descifrar porque el TPM no está allí.
- **Manipulación del arranque.** Secure Boot rechaza gestores de arranque y kernels sin firmar. Con `--tpm2-pcrs=7`, el TPM se niega a desellar cuando Secure Boot está desactivado o sus claves son distintas.
- **Un kernel o UKI distinto.** Valores fijos de PCR 11 o una política de PCR firmada restringen el desellado al kernel, initrd y línea de comandos que compilaste.
- **Aislamiento de servicios.** Cada unidad recibe solo las credenciales que declara, en un directorio respaldado en memoria mientras se ejecuta. El texto plano no está en su entorno, archivo de unidad ni tabla de procesos.

### No cubierto

Un dispositivo robado que arranca con normalidad aún tiene el TPM, la cadena de arranque firmada y los valores de PCR coincidentes, así que `systemd-creds` descifra para cualquiera que entre en el SO. Root en un sistema en ejecución puede descifrar todas las credenciales y leer el directorio de credenciales de cualquier unidad. Un usuario de servicio comprometido puede leer las credenciales de esa unidad. El sondeo del bus del TPM, el firmware malicioso y las claves privadas robadas de sbctl o de PCR quedan fuera de este modelo de amenazas.

Dos capas cubren los riesgos restantes de robo del dispositivo:

- **Cifrado de disco completo LUKS2.** Cifra root, swap y cualquier partición de datos con una frase de contraseña robusta. Si desbloqueas automáticamente LUKS2 con el TPM, exige un PIN (`systemd-cryptenroll --tpm2-with-pin=yes`) o mantén la petición de frase de contraseña. El desbloqueo automático solo con TPM y sin PIN permite que un portátil robado arranque solo y expone los datos.
- **Contraseña de administrador de BIOS/UEFI.** Define la contraseña de supervisor del firmware y mantén el orden de arranque en el disco interno. Esto impide que alguien desactive Secure Boot, reemplace sus claves o arranque otro SO desde USB. Es control de acceso, no cifrado, y en algunas placas un reinicio de CMOS o un reflasheo del firmware lo borra.

### Contrapartidas operativas

Cambiar las claves de Secure Boot, actualizar dbx o desactivar Secure Boot cambia PCR 7, y las credenciales cifradas contra el valor antiguo dejan de descifrarse; volver a cifrarlas requiere el secreto original, así que guarda el original en un gestor de contraseñas. Limpiar el TPM o restablecer el firmware puede destruir la raíz de sellado del TPM, haciendo irrecuperables las credenciales cifradas con TPM. Si usas `--with-key=auto` y pierdes `/var/lib/systemd/credential.secret` o reinstalas el SO sin conservarlo, las credenciales también quedan irrecuperables. Si quieres que las credenciales sobrevivan a una reinstalación del SO y dependan solo del TPM y la política de arranque, usa `--with-key=tpm2` explícitamente. Las actualizaciones del kernel rompen los vínculos fijos de PCR 11, por eso merece la pena configurar una política de PCR firmada una vez. Las credenciales están limitadas a 1 MB por unidad, así que resérvalas para contraseñas, tokens y claves.

## Conclusión

Poner en marcha una cadena funcional lleva una tarde la primera vez: inscribe tus propias claves de Secure Boot con `sbctl`, firma la UKI y systemd-boot, verifica con `sbctl verify`, luego cifra secretos con `systemd-creds` usando `--tpm2-pcrs=7` y, opcionalmente, una política de PCR 11 firmada. Pásalos a las unidades con `LoadCredentialEncrypted=` o incrusta los pequeños con `SetCredentialEncrypted=`, y el servicio lee un archivo desde `$CREDENTIALS_DIRECTORY`.

No hay ningún demonio ni almacén de secretos adicional. Los secretos permanecen cifrados en copias de seguridad y gestión de configuración, y el texto plano solo existe mientras se ejecuta el servicio que lo necesita.
