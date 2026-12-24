---
title: Crear imágenes de contenedor optimizadas con Buildah en GitHub Actions
date: 2026-08-12
summary: Buildah viene preinstalado en los runners ubuntu-24.04 de GitHub, así que puedes crear y publicar imágenes de contenedor con simples scripts de shell y sin acciones externas. Cómo funcionan buildah from/run/copy/commit y cómo mantener mínimo el número de capas y el tamaño de la imagen, usando los scripts de compilación de opencode-server como ejemplo real.
tags:
  - Buildah
  - Containers
  - GitHub Actions
  - CI/CD
  - Docker
---

Buildah es una herramienta sin daemon para crear imágenes de contenedor OCI y Docker. A diferencia de Docker, no tiene un daemon en ejecución permanente y funciona por completo comando a comando: creas un contenedor de trabajo, lo modificas con `buildah run` y `buildah copy`, y solo cuando estás conforme lo confirmas como imagen. Por eso encaja muy bien en CI, y lo mejor es que en GitHub Actions no necesitas instalar nada: **buildah viene preinstalado en la imagen del runner `ubuntu-24.04` de GitHub**, así que puedes crear y publicar imágenes solo con comandos de shell, sin acciones de terceros.

Este artículo explica cómo funciona buildah, cómo usarlo directamente en GitHub Actions y cómo estructurar los pasos de compilación para conseguir capas mínimas e imágenes optimizadas. Los ejemplos provienen de un proyecto real, el repositorio [opencode-server](https://github.com/aardbol/opencode-server), que crea así imágenes de contenedor endurecidas y multiarquitectura del servidor de OpenCode.

## Cómo funciona Buildah

El conjunto de comandos de Buildah se corresponde casi uno a uno con las instrucciones de un Dockerfile:

```text
buildah from     → FROM
buildah run      → RUN
buildah copy     → COPY
buildah config   → ENV / CMD / ENTRYPOINT / LABEL / USER / ...
buildah commit   → (implicit final step)
```

El comando clave es `buildah run`. Ejecuta un proceso dentro del entorno contenedorizado, con un espacio de nombres de montaje sobre el sistema de archivos del contenedor de trabajo, de modo que cada archivo que escribe el comando queda en la imagen. Nada se escribe en la imagen final hasta que llamas a `buildah commit`.

Una diferencia importante con Docker: el contenedor de trabajo acumula los cambios en una única capa escribible, y `buildah run` *no* crea una instantánea de una nueva capa en cada invocación. Las capas solo se crean cuando haces `buildah commit` (o cuando compilas desde un Dockerfile con `buildah bud`, donde cada paso `RUN`/`COPY` se convierte en una capa). Por lo tanto, en el flujo manual `from`/`run`/`commit`, el número de llamadas a `buildah run` no afecta al número de capas: obtienes una capa nueva por cada commit.

## Por qué importa el número de capas

Cada `buildah commit` genera una capa nueva, y cada paso `RUN`/`COPY` de una compilación con Dockerfile mediante `buildah bud` añade una más. Las capas son la forma en que los registros de imágenes y los runtimes comparten y almacenan datos en caché, pero tener más capas implica:

- Más almacenamiento en el registro y en cada descarga.
- Descargas de imagen más grandes y lentas: cada capa debe descargarse y descomprimirse.
- Más metadatos del sistema de archivos que recorrer al iniciar el contenedor.

Para conseguir un número mínimo de capas tienes dos estrategias:

1. **Hacer commit una sola vez.** En el flujo `from`/`run`/`commit`, haz primero todas las modificaciones y llama a `buildah commit` una única vez al final.
2. **Squash al hacer commit.** `buildah commit --squash` fusiona toda la imagen en una única capa.

## Ejemplo real: opencode-server

El repositorio [opencode-server](https://github.com/aardbol/opencode-server) crea imágenes de contenedor endurecidas para el servidor de [OpenCode](https://opencode.ai). Usa buildah directamente desde GitHub Actions, con scripts por variante (`build-alpine.sh`, `build-debian.sh`) que comparten una rutina de compilación común.

### Crear el contenedor de trabajo

```bash
CTR=$(buildah from "docker.io/${BASE_IMAGE}")
```

`buildah from` descarga la imagen base y te devuelve un identificador de contenedor (`$CTR`). Todavía no hay nada en ejecución: es solo una imagen cuyas capas se montan para modificarlas.

### Modificar dentro de un entorno contenedorizado

Los scripts de cada variante instalan los paquetes en una sola llamada a `buildah run`. La limpieza (`rm -rf /var/lib/apt/lists/*`) se añade para eliminar cualquier índice de paquetes en caché y reducir aún más el tamaño final de la imagen.

```bash
install_packages() {
  local ctr="$1"
  buildah run "${ctr}" -- sh -c "apt-get update && \
    apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl git jq openssh-client pkg-config python3 ripgrep tini unzip xz-utils zip && \
    rm -rf /var/lib/apt/lists/*"
}
```

La variante Alpine es equivalente, pero más minimalista:

```bash
install_packages() {
  local ctr="$1"
  buildah run "${ctr}" -- apk add --no-cache \
    bash build-base ca-certificates curl git jq openssh-client pkgconf python3 ripgrep tini unzip xz zip
}
```

`apk add --no-cache` omite por completo la caché del índice de paquetes, y `--no-install-recommends` en apt evita descargar dependencias innecesarias. Ambas son mejoras sencillas para conseguir imágenes más pequeñas.

Los archivos y binarios se copian en el contenedor de trabajo. Como `buildah copy` admite `--chown` y `--chmod` (y crea los directorios superiores que falten), puedes establecer la propiedad directamente al copiar:

```bash
buildah copy --chown opencode:opencode "${CTR}" "${BINARY}" /usr/local/bin/opencode
buildah copy --chown opencode:opencode "${CTR}" opencode.jsonc "${OPENCODE_CONFIG_DIR}/opencode.jsonc"
```

Ten en cuenta que `--chown` acepta un nombre solo si el usuario/grupo existe en `/etc/passwd` y `/etc/group` de la imagen; en caso contrario, pasa IDs numéricos (`--chown 10001:10001`), que siempre funcionan. `--chmod` acepta un modo numérico (por ejemplo, `--chmod 0755`).

Los metadatos de la imagen se establecen con `buildah config`: usuario, directorio de trabajo, puerto expuesto, etiquetas, healthcheck y, por último, el entrypoint:

```bash
buildah config --user opencode "${CTR}"
buildah config --workingdir "${OPENCODE_HOME_DIR}" "${CTR}"
buildah config --port "4096" "${CTR}"
buildah config --volume "${OPENCODE_HOME_DIR}" "${CTR}"
buildah config --healthcheck "CMD curl -fsS http://localhost:4096/global/health || exit 1" "${CTR}"
buildah config --label "org.opencontainers.image.source=https://github.com/aardbol/opencode-server" "${CTR}"
buildah config --entrypoint '["tini", "--", "opencode"]' "${CTR}"
buildah config --cmd '["serve"]' "${CTR}"
```

Antes de hacer commit, se verifica la imagen ejecutando las herramientas dentro del entorno del contenedor:

```bash
buildah run "${CTR}" -- tini --version >/dev/null || exit 1
buildah run "${CTR}" -- opencode --version >/dev/null || exit 1
```

### Hacer commit y limpiar

```bash
buildah commit --format docker "${CTR}" "${IMAGE}:${IMAGE_TAG}"
buildah rm "${CTR}"
```

El contenedor se confirma como imagen y se elimina, dejando un estado limpio para la siguiente compilación.

## Buildah en GitHub Actions

Como buildah viene incluido en el runner, toda la compilación es solo un paso `run:`. El flujo de trabajo de opencode-server compila en paralelo una matriz de variantes y arquitecturas:

```yaml
strategy:
  fail-fast: false
  matrix:
    include:
      - variant: alpine
        arch: amd64
        runner: ubuntu-24.04
      - variant: alpine
        arch: arm64
        runner: ubuntu-24.04-arm
      - variant: debian
        arch: amd64
        runner: ubuntu-24.04
      - variant: debian
        arch: arm64
        runner: ubuntu-24.04-arm

steps:
  - uses: actions/checkout@v7

  - name: Build ${{ matrix.arch }} image
    env:
      OPENCODE_VERSION: ${{ needs.detect.outputs.version }}
      TARGETARCH: ${{ matrix.arch }}
      IMAGE_TAG: ${{ steps.tags.outputs.image_tag }}
    run: ./build-${{ matrix.variant }}.sh

  - name: Push ${{ matrix.arch }} image
    run: |
      buildah push "${IMAGE}:${{ steps.tags.outputs.image_tag }}" \
        "docker://${IMAGE}:${{ steps.tags.outputs.image_tag }}"
```

Sin paso `setup`, sin daemon y sin acciones adicionales: solo el script. El runner nativo `ubuntu-24.04-arm` hace que las compilaciones multiarquitectura reales sean sencillas.

## Publicar en un registro

`buildah push` escribe la imagen en un registro de contenedores. Combinado con `buildah login`, gestiona la autenticación sin ninguna herramienta especial:

```bash
buildah login -u "${REGISTRY_USER}" -p "${REGISTRY_PASSWORD}" ghcr.io
buildah push --format docker "${IMAGE}:${IMAGE_TAG}" "docker://ghcr.io/your-org/your-image:${IMAGE_TAG}"
```

Para imágenes multiarquitectura, publica cada arquitectura con su propia etiqueta y combínalas en una lista de manifiestos con `buildah manifest`, o usa una acción dedicada si prefieres no automatizarlo con un script.

## Consejos para imágenes optimizadas y minimalistas

- **Limpia las cachés de paquetes antes de hacer commit.** `rm -rf /var/lib/apt/lists/*` y `apk add --no-cache` mantienen las cachés fuera de la capa confirmada, que es lo que realmente reduce el tamaño de la imagen.
- **Haz commit una sola vez, al final.** Cada `buildah commit` añade una capa, así que evita confirmar estados intermedios en el flujo de trabajo manual.
- **Usa `--squash` al hacer commit** para forzar una sola capa cuando quieras el mínimo absoluto: `buildah commit --squash "${CTR}" "${IMAGE}:${TAG}"`.
- **Prefiere `apk add --no-cache` y `apt-get --no-install-recommends`** para omitir cachés y dependencias innecesarias.
- **Verifica dentro del contenedor** con `buildah run` antes de hacer commit. Así detectas instalaciones rotas en la compilación, no en el despliegue.
- **Establece la propiedad al copiar, no con un `chown` aparte.** `buildah copy --chown` / `--chmod` lo resuelve en un solo paso y crea los directorios superiores automáticamente. Esto es solo por eficiencia, ya que no añade una capa independiente.
- **Configura los metadatos inmutables al final** (`buildah config` no añade ninguna capa al sistema de archivos), así puedes actualizar las etiquetas sin volver a crear capas.
- **Fija las imágenes base** (por ejemplo, `alpine:3.23`, `debian:13.6-slim`) y compila en CI de forma programada para incorporar automáticamente las actualizaciones de seguridad.

## Conclusión

Buildah ofrece una forma sin daemon y automatizable mediante scripts de crear imágenes de contenedor que encaja de forma natural en GitHub Actions. Como viene preinstalado en el runner, no hay nada que instalar ni dependencias de acciones de terceros: solo scripts de shell que usan `buildah from`, modifican con `buildah run` y confirman con `buildah commit`.

Si haces commit una sola vez al final, limpias las cachés de paquetes dentro del contenedor y aplicas squash cuando importa, mantienes bajos el número de capas y el tamaño de las imágenes. El repositorio [opencode-server](https://github.com/aardbol/opencode-server) es una implementación de referencia funcional: imágenes endurecidas, multiarquitectura y minimalistas creadas por completo con buildah en GitHub Actions.
