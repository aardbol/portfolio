---
title: Geoptimaliseerde containerimages bouwen met Buildah in GitHub Actions
date: 2026-08-12
summary: Buildah is voorgeïnstalleerd op GitHub's ubuntu-24.04-runners, dus je kunt containerimages bouwen en pushen met gewone shellscripts en zonder externe actions. Hoe buildah from/run/copy/commit werkt, en hoe je het aantal layers en de imagegrootte minimaal houdt, met de buildscripts van opencode-server als echt voorbeeld.
tags:
  - Buildah
  - Containers
  - GitHub Actions
  - CI/CD
  - Docker
---

Buildah is een daemonloze tool voor het bouwen van OCI- en Docker-containerimages. Anders dan Docker heeft het geen langlopende daemon en werkt het volledig per commando: je maakt een werkcontainer aan, past deze aan met `buildah run` en `buildah copy`, en pas wanneer je tevreden bent commit je hem tot een image. Dat maakt het uitstekend geschikt voor CI, en het mooiste is dat je op GitHub Actions niets hoeft te installeren: **buildah is voorgeïnstalleerd op de runner-image `ubuntu-24.04` van GitHub**, dus je kunt images volledig bouwen en pushen met shellcommando's, zonder third-party actions.

Deze post laat zien hoe buildah werkt, hoe je het direct in GitHub Actions gebruikt, en hoe je je buildstappen structureert voor zo weinig mogelijk layers en geoptimaliseerde images. De voorbeelden komen uit een echt project, de repository [opencode-server](https://github.com/aardbol/opencode-server), die op deze manier geharde multi-arch OpenCode-servercontainerimages bouwt.

## Hoe Buildah werkt

De commandoset van Buildah komt bijna één-op-één overeen met Dockerfile-instructies:

```text
buildah from     → FROM
buildah run      → RUN
buildah copy     → COPY
buildah config   → ENV / CMD / ENTRYPOINT / LABEL / USER / ...
buildah commit   → (implicit final step)
```

Het belangrijkste commando is `buildah run`. Het voert een proces uit in een gecontaineriseerde omgeving, een mount-namespace bovenop het bestandssysteem van de werkcontainer, zodat elk bestand dat het commando schrijft in de image terechtkomt. Er wordt niets naar de uiteindelijke image geschreven totdat je `buildah commit` aanroept.

Een belangrijk verschil met Docker: een werkcontainer verzamelt wijzigingen in één beschrijfbare layer, en `buildah run` maakt *niet* bij elke aanroep een snapshot van een nieuwe layer. Layers worden pas aangemaakt wanneer je `buildah commit` uitvoert (of bouwt vanuit een Dockerfile met `buildah bud`, waarbij elke `RUN`/`COPY`-stap een layer wordt). Met de handmatige `from`/`run`/`commit`-flow heeft het aantal `buildah run`-aanroepen dus geen invloed op je aantal layers — je krijgt één nieuwe layer per commit.

## Waarom het aantal layers belangrijk is

Elke `buildah commit` produceert een nieuwe layer, en elke `RUN`/`COPY`-stap in een `buildah bud`-Dockerfile-build voegt er één toe. Layers zijn hoe containerregisters en runtimes data delen en cachen, maar meer layers betekent:

- Meer opslag in het register en bij elke pull.
- Grotere, langzamere image-pulls: elke layer moet worden opgehaald en uitgepakt.
- Meer bestandssysteemmetadata om bij het starten van de container te doorlopen.

Voor zo weinig mogelijk layers heb je twee knoppen:

1. **Commit één keer.** Doe in de `from`/`run`/`commit`-flow eerst alle aanpassingen en roep `buildah commit` één keer aan het einde aan.
2. **Squash bij commit.** `buildah commit --squash` voegt de hele image samen tot één layer.

## Echt voorbeeld: opencode-server

De repository [opencode-server](https://github.com/aardbol/opencode-server) bouwt geharde containerimages voor de [OpenCode](https://opencode.ai)-server. Het gebruikt buildah direct vanuit GitHub Actions, met scripts per variant (`build-alpine.sh`, `build-debian.sh`) die een gemeenschappelijke buildroutine delen.

### De werkcontainer aanmaken

```bash
CTR=$(buildah from "docker.io/${BASE_IMAGE}")
```

`buildah from` haalt de basisimage op en geeft je een containerhandle (`$CTR`). Er draait nog niets; het is alleen een image waarvan de layers zijn gemount voor aanpassingen.

### Aanpassen in een gecontaineriseerde omgeving

De variantscripts installeren pakketten met één `buildah run`-aanroep. De opschoning (`rm -rf /var/lib/apt/lists/*`) is toegevoegd om gecachte pakketindexen te verwijderen en zo de uiteindelijke imagegrootte verder te verkleinen.

```bash
install_packages() {
  local ctr="$1"
  buildah run "${ctr}" -- sh -c "apt-get update && \
    apt-get install -y --no-install-recommends \
      build-essential ca-certificates curl git jq openssh-client pkg-config python3 ripgrep tini unzip xz-utils zip && \
    rm -rf /var/lib/apt/lists/*"
}
```

De Alpine-variant is gelijkwaardig maar minimaler:

```bash
install_packages() {
  local ctr="$1"
  buildah run "${ctr}" -- apk add --no-cache \
    bash build-base ca-certificates curl git jq openssh-client pkgconf python3 ripgrep tini unzip xz zip
}
```

`apk add --no-cache` slaat de pakketindexcache volledig over, en `--no-install-recommends` bij apt voorkomt het binnenhalen van onnodige afhankelijkheden. Beide zijn makkelijke winsten voor kleinere images.

Bestanden en binaries worden naar de werkcontainer gekopieerd. Omdat `buildah copy` `--chown` en `--chmod` ondersteunt (en ontbrekende bovenliggende mappen aanmaakt), kun je eigenaarschap direct bij het kopiëren instellen:

```bash
buildah copy --chown opencode:opencode "${CTR}" "${BINARY}" /usr/local/bin/opencode
buildah copy --chown opencode:opencode "${CTR}" opencode.jsonc "${OPENCODE_CONFIG_DIR}/opencode.jsonc"
```

Let op: `--chown` accepteert een naam alleen als de gebruiker/groep bestaat in `/etc/passwd` en `/etc/group` van de image; geef anders numerieke ID's mee (`--chown 10001:10001`), die altijd werken. `--chmod` verwacht een numerieke modus (bijv. `--chmod 0755`).

Vervolgens wordt de imagemetadata ingesteld met `buildah config` — gebruiker, werkmap, gepubliceerde poort, labels, healthcheck en tot slot het entrypoint:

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

Voor het committen wordt de image geverifieerd door de tools in de containeromgeving uit te voeren:

```bash
buildah run "${CTR}" -- tini --version >/dev/null || exit 1
buildah run "${CTR}" -- opencode --version >/dev/null || exit 1
```

### Committen en opruimen

```bash
buildah commit --format docker "${CTR}" "${IMAGE}:${IMAGE_TAG}"
buildah rm "${CTR}"
```

De container wordt als image gecommit en verwijderd, zodat er een schone staat voor de volgende build overblijft.

## Buildah in GitHub Actions

Omdat buildah op de runner is meegeleverd, bestaat de hele build gewoon uit één `run:`-stap. De opencode-server-workflow bouwt een matrix van varianten en architecturen parallel:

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

Geen `setup`-stap, geen daemon, geen extra action - gewoon het script. De native `ubuntu-24.04-arm`-runner maakt echte multi-arch builds eenvoudig.

## Naar een register pushen

`buildah push` schrijft de image naar een containerregister. Gecombineerd met `buildah login` regelt het authenticatie zonder speciale tooling:

```bash
buildah login -u "${REGISTRY_USER}" -p "${REGISTRY_PASSWORD}" ghcr.io
buildah push --format docker "${IMAGE}:${IMAGE_TAG}" "docker://ghcr.io/your-org/your-image:${IMAGE_TAG}"
```

Voor multi-arch images push je elke architectuur naar een eigen tag en combineer je ze tot een manifestlijst met `buildah manifest`, of gebruik je een speciale action als je het liever niet script.

## Tips voor geoptimaliseerde, minimale images

- **Ruim pakketcaches op vóór het committen.** `rm -rf /var/lib/apt/lists/*` en `apk add --no-cache` houden caches buiten de gecommitte layer, en dat is wat de image daadwerkelijk kleiner maakt.
- **Commit één keer, aan het einde.** Elke `buildah commit` voegt een layer toe, dus vermijd het committen van tussenliggende staten in de handmatige workflow.
- **Gebruik `--squash` bij commit** om één layer af te dwingen wanneer je het absolute minimum wilt: `buildah commit --squash "${CTR}" "${IMAGE}:${TAG}"`.
- **Geef de voorkeur aan `apk add --no-cache` en `apt-get --no-install-recommends`** om caches en onnodige afhankelijkheden over te slaan.
- **Verifieer in de container** met `buildah run` vóór het committen. Dat vangt kapotte installaties tijdens de build af, niet pas bij de deploy.
- **Stel eigenaarschap in bij het kopiëren, niet met een aparte `chown`-run.** `buildah copy --chown` / `--chmod` regelt het in één stap en maakt bovenliggende mappen automatisch aan. Dit is alleen voor efficiëntie, omdat het geen aparte layer toevoegt.
- **Stel onveranderlijke metadata als laatste in** (`buildah config` voegt geen bestandssysteemlayer toe), zodat je labels kunt bijwerken zonder layers opnieuw aan te maken.
- **Pin basisimages** (bijv. `alpine:3.23`, `debian:13.6-slim`) en bouw in CI volgens een schema om beveiligingsupdates automatisch op te pikken.

## Tot slot

Buildah geeft je een daemonloze, scriptbare manier om containerimages te bouwen die natuurlijk past bij GitHub Actions. Omdat het op de runner is voorgeïnstalleerd, hoef je niets te installeren en ben je niet afhankelijk van third-party actions — alleen shellscripts die `buildah from` gebruiken, aanpassen met `buildah run` en committen met `buildah commit`.

Door aan het einde één keer te committen, pakketcaches in de container op te ruimen en te squashen wanneer het ertoe doet, houd je het aantal layers en de imagegroottes laag. De repository [opencode-server](https://github.com/aardbol/opencode-server) is een werkende referentie-implementatie: geharde, multi-arch, minimale images die volledig met buildah in GitHub Actions zijn gebouwd.
