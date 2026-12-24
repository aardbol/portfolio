---
title: Geheimen versleutelen met systemd-creds, TPM2 en Secure Boot
date: 2026-12-22
summary: Geheimen op Linuxservers belanden meestal in plaintext env-bestanden of unitbestanden. systemd-creds versleutelt ze in rust, verzegeld met de TPM2 en optioneel met Secure Boot-PCR's. Stel Secure Boot in met sbctl, bind er je credentials aan en geef ze alleen aan systemd-units wanneer de service start.
tags:
  - Linux
  - systemd
  - TPM
  - Secure Boot
  - sbctl
  - Security
---

De meeste services halen hun geheimen nog steeds uit een plaintext-bestand: `/etc/restic/env`, `EnvironmentFile=` in een unit of, erger nog, ingebakken in de containerimage. Permissies houden andere gebruikers buiten, maar het geheim staat nog steeds in back-ups, disksnapshots en configuratierepositories. Een gestolen schijf legt alles bloot.

`systemd-creds` neemt een andere aanpak. Het versleutelt een credential met AES256-GCM met een sleutel die is afgeleid van de TPM2-chip van de machine, een bestand dat alleen root kan lezen op de OS-installatie, of beide. De ciphertext kun je veilig in `/etc`, back-ups en configuratiebeheer bewaren. systemd ontsleutelt hem wanneer de unit start en geeft de service een alleen-lezen bestand in een geheugengebaseerde map.

TPM-versleuteling op zich is niet gebonden aan de bootketen. Tenzij je een PCR-beleid toevoegt, kan elk OS dat op dezelfde machine wordt gestart de TPM vragen om de credential te ontsleutelen. Daar komt Secure Boot om de hoek: onderteken de bootketen, bind de credential aan het Secure Boot-beleid in PCR 7 en pin eventueel de exacte unified kernel image (UKI) via PCR 11 of een ondertekend PCR-beleid.

Deze walkthrough volgt mijn setup: Arch Linux, systemd-boot met een UKI, `sbctl` voor Secure Boot en systemd 262. De systemd-creds-onderdelen werken op elke distributie met systemd 250+; alleen de boot- en UKI-stappen moeten worden aangepast. Commando's die `/etc`, EFI-variabelen of TPM-apparaten aanraken, vereisen root.

## Secure Boot instellen met sbctl

`sbctl` maakt je eigen PK-, KEK- en db-sleutels aan, schrijft ze in de firmware in, ondertekent EFI-binaries en onthoudt welke bestanden zijn ondertekend zodat ze na updates opnieuw worden ondertekend.

Begin met controleren wat de machine momenteel heeft:

```bash
bootctl status
sbctl status
systemd-analyze has-tpm2
```

`bootctl status` zou UEFI-firmware moeten tonen, `TPM2 Support: yes` en dat je een UKI start vanuit `/EFI/Linux/`. `sbctl status` toont de status van Secure Boot en Setup Mode. `systemd-analyze has-tpm2` zou `yes` moeten printen gevolgd door de beschikbare TPM-functies.

Voordat je aan sleutels komt: houd een rescue-USB bij de hand, zorg dat je in de firmware-instellingen kunt komen en Secure Boot kunt uitschakelen, en maak een back-up van de sleutels nadat je ze hebt aangemaakt. Als de machine Windows BitLocker gebruikt, sla dan de BitLocker-herstellingssleutel op. Als root wordt ontgrendeld via een TPM2 PCR 7-beleid, dan verandert het vervangen van de Secure Boot-sleutels PCR 7, dus je moet de LUKS-sleutel daarna opnieuw inschrijven.

### Maak je eigen sleutels aan

Herstart in de firmware-instellingen en verwijder de bestaande Secure Boot-sleutels of kies de optie om Setup Mode in te gaan. Op sommige moederborden heet dit "Reset to Setup Mode" of "Delete all Secure Boot variables". Herstart daarna en bevestig:

```bash
sbctl status
```

Het zou `Setup Mode: Enabled` en `Secure Boot: Disabled` moeten melden. Maak nu de sleutels aan en schrijf ze in:

```bash
sudo sbctl create-keys
sudo sbctl enroll-keys --microsoft --firmware-builtin
```

`create-keys` schrijft de PK-, KEK- en db-sleutels naar `/var/lib/sbctl/keys`. Kopieer die map naar een veilige, versleutelde en indien mogelijk offline locatie. Je hebt die sleutels nodig om toekomstige kernels en bootloader-updates te ondertekenen, en als je ze verliest moet je een nieuwe set inschrijven.

Beide vlaggen zijn optioneel. `--microsoft` voegt de UEFI-certificaten van Microsoft toe aan de trusted stores, en `--firmware-builtin` kopieert de OEM-certificaten die standaard in de firmware zitten. Het bovenstaande commando behoudt beide, een conservatieve keuze. Zonder beide vlaggen is alleen je eigen sleutel vertrouwd, dus alles wat door Microsoft of een OEM is ondertekend kan de validatie falen: option ROMs (GPU-firmware, netwerk-boot-ROMs, RAID-controllers, docks) die de firmware uitvoert voordat Linux start, Windows dual boot, en sommige firmware-updates of hersteltools van leveranciers. Kernel-drivers `amdgpu` of `i915` zijn niet afhankelijk van certificaten; ze laden nadat de kernel is opgestart.

Beide vlaggen weglaten geeft een strenger trustmodel. Als je geen Windows hebt, geen discrete GPU voor de weergave op zijn option ROM vertrouwt en firmware-updates alleen met jouw sleutels werken, is dat prima. De tussenoptie is alleen `--microsoft`, of het inschrijven van afzonderlijke option-ROM-hashes uit het TPM-eventlog.

Op sommige firmware zijn de bestaande efivar-bestanden onveranderlijk en weigert sbctl ze te overschrijven. Het print de paden, en `chattr -i` op die bestanden laat de inschrijving verdergaan. Dat staat los van de vlaggen hierboven; het komt alleen voor wanneer de firmware de oude KEK of db behoudt nadat je Setup Mode bent binnengegaan.

### Onderteken de bootketen

De UKI bevat de kernel en initrd, dus onderteken hem en sla hem op in de sbctl-database:

```bash
sudo sbctl sign -s /boot/EFI/Linux/arch-linux.efi
```

Als je een fallback-UKI of meer kernels hebt, onderteken die dan ook. Het pakket `sbctl` bevat een pacman-hook (`zz-sbctl.hook`) die `sbctl sign-all` uitvoert wanneer upgrades kernels, EFI-binaries of `/boot` raken, waardoor opnieuw gebouwde UKI's na een kernelupdate opnieuw worden ondertekend.

systemd-boot is ook een EFI-binary en heeft een geldige handtekening nodig. De kopie op de ESP direct ondertekenen gaat stuk wanneer `systemd-boot-update.service` hem vervangt, dus onderteken de kopie in `/usr/lib` en laat bootctl de ondertekende versie kopiëren:

```bash
sudo sbctl sign -s \
  -o /usr/lib/systemd/boot/efi/systemd-bootx64.efi.signed \
  /usr/lib/systemd/boot/efi/systemd-bootx64.efi
sudo bootctl update
sudo systemctl enable --now systemd-boot-update.service
```

Op Arch is `systemd-boot-update.service` meestal al ingeschakeld. Die draait `bootctl update` bij het opstarten, wat de `.signed`-binary naar de ESP kopieert.

Als er andere EFI-tools op de ESP staan, zoals memtest of een EFI-shell, onderteken die dan ook. Controleer daarna:

```bash
sudo sbctl verify
```

Elk bestand dat deel uitmaakt van het opstartpad zou als ondertekend moeten worden weergegeven. De pacman-hook draait alleen bij pakkettransacties. Na het handmatig uitvoeren van `sudo mkinitcpio -P` moet je zelf `sudo sbctl sign-all` draaien.

### Secure Boot inschakelen

Herstart in de firmware-instellingen en schakel Secure Boot in, en start daarna normaal op. Controleer daarna:

```bash
sbctl status
bootctl status
```

`sbctl status` zou `Setup Mode: Disabled` en `Secure Boot: Enabled` moeten tonen. `bootctl status` zou `Secure Boot: enabled (user)` en `Measured UKI: yes` moeten zeggen. Als de machine niet opstart, schakel Secure Boot uit in de firmware-instellingen en herstel de vorige sleutels; de rescue-USB is er voor dat geval.

## Hoe systemd-creds werkt

Versleutelde credentials worden gemaakt met `systemd-creds encrypt`. De uitvoer is Base64-gecodeerde ciphertext, zowel geverifieerd als versleuteld. De credentialnaam zit er ook in, dus een credential die als `restic-password` is versleuteld kan niet worden hernoemd en als `api-token` worden gebruikt.

Welke sleutel de ciphertext beschermt, kies je met `--with-key=`:

- `host` gebruikt `/var/lib/systemd/credential.secret`, een willekeurige sleutel die alleen root kan lezen op de OS-installatie. Het werkt zonder TPM, maar een volledige kopie van de schijf en dat bestand kan elders worden ontsleuteld.
- `tpm2` leidt de sleutel af in de TPM2-chip en seal hem aan de storage root key van de TPM. De credential kan alleen op die machine worden ontsleuteld en er is geen hostsleutel nodig. Dit is ook de modus die vanuit de initrd kan worden gebruikt.
- `host+tpm2`, of `auto` (de standaard), vereist zowel de TPM als de lokale installatie. Op een typisch systeem met een TPM en een persistente `/var`, kiest `auto` dit.

Geen van deze modi bindt ontsleuteling standaard aan de opstartstatus. De optie `--tpm2-pcrs=` doet dat wel. Zonder die optie wordt het TPM-deel ontsleuteld zonder PCR-controles: elk OS dat op de machine wordt gestart kan de TPM gebruiken en, met toegang tot de hostsleutel, de credential ontsleutelen.

PCR's zijn de metingsregisters van de TPM. De relevante hier zijn PCR 7, die het Secure Boot-beleid bevat (de ingeschakelde status en de ingeschreven PK-, KEK- en db/dbx-sleutels), en PCR 11, waar systemd-stub de kernel, initrd, commandoregel en andere secties van de UKI in meet. Voeg `--tpm2-pcrs=7` toe om ontsleuteling te koppelen aan Secure Boot dat aan blijft staan met jouw sleutels. Voeg PCR 11 toe om het te koppelen aan de exacte opgestarte UKI.

Elke herbouw van de kernel of initrd verandert PCR 11. Vaste waarden (`--tpm2-pcrs=7+11`) betekenen dat je elk geheim na een kernelupdate opnieuw moet versleutelen. Voor UKI's lost een ondertekend PCR-beleid dat op: de UKI bevat een handtekening over de verwachte PCR 11-waarden, ondertekend met een aparte PCR-sleutel, en systemd-creds accepteert elke meting met een geldige handtekening van de publieke sleutel die je hebt meegegeven. De opgestarte UKI kan na een update veranderen, terwijl de publieke sleutel gelijk blijft.

Je kunt de huidige waarden en PCR-namen bekijken met:

```bash
systemd-analyze pcrs
```

## Een geheim versleutelen

Maak de versleutelde credentialopslag aan en versleutel een geheim zonder de plaintext naar schijf te schrijven:

```bash
sudo install -d -m 0700 /etc/credstore.encrypted
umask 077
systemd-ask-password -n "Restic password: " | \
  sudo systemd-creds encrypt --name=restic-password \
    --with-key=auto --tpm2-pcrs=7 \
    - /etc/credstore.encrypted/restic-password
```

Je hoeft niet eerst `sudo systemd-creds setup` te draaien; de hostsleutel wordt op verzoek aangemaakt zodra een credential hem voor het eerst nodig heeft. Het bovenstaande commando leest het wachtwoord van de terminal, versleutelt het als de credential `restic-password` en schrijft de ciphertext naar het bestand met dezelfde naam. Het argument `--tpm2-pcrs=7` bindt het TPM-beleid aan de Secure Boot-status. Zonder dat zou Secure Boot uitschakelen of een ander OS starten de ontsleuteling niet tegenhouden.

Controleer dat het ontsleutelt op het huidige, correct opgestarte systeem:

```bash
sudo systemd-creds decrypt /etc/credstore.encrypted/restic-password
```

Dit print de plaintext naar je terminal, dus wis het scherm als dat ertoe doet. Je kunt het ook testen zoals een unit het zal gebruiken:

```bash
sudo systemd-run --pipe --wait \
  -p LoadCredentialEncrypted=restic-password:/etc/credstore.encrypted/restic-password \
  systemd-creds cat restic-password
```

Als je opstart zonder Secure Boot of met andere Secure Boot-sleutels, zouden beide commando's moeten falen omdat PCR 7 niet meer overeenkomt. Als een van beide toch slaagt, werkt de PCR-binding niet zoals verwacht.

### Optioneel: de UKI vastpinnen zonder bij updates te breken

Sla deze sectie over als binden aan PCR 7 genoeg is. Wil je ook vereisen dat de UKI door jou is gebouwd, voeg dan een ondertekend PCR-beleid op PCR 11 toe. Installeer op Arch `systemd-ukify`. mkinitcpio geeft het maken van de UKI automatisch over aan ukify zodra die is geïnstalleerd en geeft `/etc/kernel/uki.conf` eraan door.

Genereer een apart PCR-ondertekeningssleutelpaar:

```bash
sudo ukify genkey \
  --pcr-private-key=/etc/systemd/tpm2-pcr-private-key.pem \
  --pcr-public-key=/etc/systemd/tpm2-pcr-public-key.pem
```

Voeg het ondertekeningsbeleid toe aan `/etc/kernel/uki.conf`:

```ini
[UKI]
PCRPKey=/etc/systemd/tpm2-pcr-public-key.pem

[PCRSignature:system]
PCRPrivateKey=/etc/systemd/tpm2-pcr-private-key.pem
PCRPublicKey=/etc/systemd/tpm2-pcr-public-key.pem
```

Zet `SecureBootPrivateKey` of `SecureBootCertificate` niet in dit bestand wanneer je `sbctl` gebruikt; sbctl ondertekent de voltooide UKI met zijn eigen db-sleutel. Bouw opnieuw en onderteken opnieuw, en controleer dan of de UKI de beleidssecties bevat:

```bash
sudo mkinitcpio -P
sudo sbctl sign-all
ukify inspect /boot/EFI/Linux/arch-linux.efi
```

De uitvoer zou de secties `.pcrsig` en `.pcrpkey` moeten tonen. Die secties zorgen ervoor dat systemd-stub de handtekening en de publieke sleutel bij het opstarten in `/run/systemd/tpm2-pcr-signature.json` en `/run/systemd/tpm2-pcr-public-key.pem` plaatst.

Versleutel de credential opnieuw met het ondertekende beleid en PCR 7:

```bash
systemd-ask-password -n "Restic password: " | \
  sudo systemd-creds encrypt --name=restic-password \
    --with-key=auto --tpm2-pcrs=7 \
    --tpm2-public-key=/etc/systemd/tpm2-pcr-public-key.pem \
    --tpm2-public-key-pcrs=11 \
    - /etc/credstore.encrypted/restic-password
```

Als de publieke sleutel op de standaardlocatie `/etc/systemd/tpm2-pcr-public-key.pem` staat, vindt systemd hem automatisch, en PCR 11 is de standaard voor ondertekende beleidsregels.

De privésleutel van de PCR is nu net zo gevoelig als de sbctl-sleutels. Wie hem heeft, kan metingen voor een aangepaste UKI ondertekenen en de credential ontgrendelen. Zorg dat alleen root hem kan lezen, maak er een back-up van samen met de sbctl-sleutels, of verplaats hem naar een hardwaretoken via de OpenSSL-signingprovider-ondersteuning van ukify.

## Credentials doorgeven aan een systemd-unit

In een unit laad je de versleutelde credential met `LoadCredentialEncrypted=` in de sectie `[Service]`. systemd ontsleutelt hem als de manager (root) en maakt dan een alleen-lezen, geheugengebaseerde kopie voor het serviceproces, eigendom van de servicegebruiker met modus `0400`, beschikbaar op `$CREDENTIALS_DIRECTORY/<name>`. De map wordt verwijderd wanneer de service stopt. De service heeft nooit toegang nodig tot de TPM, de hostsleutel of de ciphertext.

Hier is een restic-back-upunit die zijn wachtwoord en repository als aparte credentials ontvangt. Versleutel de repository-URL met hetzelfde commando onder de naam `restic-repository`.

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

`%d` wordt uitgebreid naar de credentials-map, dus de programma's hoeven alleen het pad naar elk bestand te krijgen. In een script gebruik je in plaats daarvan `$CREDENTIALS_DIRECTORY`. Restic leest de paden uit zijn `_FILE`-omgevingsvariabelen.

De expliciete vorm `name:/path` laat de unit falen wanneer een versleuteld bestand ontbreekt. Er is ook een verkorte vorm, `LoadCredentialEncrypted=restic-password`, die in `/etc/credstore.encrypted/`, `/run/credstore.encrypted/` en `/usr/lib/credstore.encrypted/` zoekt naar een bestand met die naam. Dat is handig, maar een ontbrekende credential is daar niet fataal, dus voor geheimen die de unit echt nodig heeft is het expliciete pad veiliger.

Voor één geheim en een kleine unit sluit `SetCredentialEncrypted=` de ciphertext rechtstreeks in het unitbestand in:

```bash
systemd-ask-password -n "API token: " | \
  sudo systemd-creds encrypt --name=api-token \
    --with-key=auto --tpm2-pcrs=7 -p - -
```

Plak de resulterende regel `SetCredentialEncrypted=api-token: ...` in `[Service]`. Unitbestanden zijn voor iedereen leesbaar, maar ciphertext kun je daar veilig blootstellen; hij is nog steeds gebonden aan de machine, de TPM en de credentialnaam. Het nadeel is dat het unitbestand en de diffs vol Base64 raken, dus voor meerdere of regelmatig geroteerde geheimen zijn de aparte `LoadCredentialEncrypted=`-bestanden makkelijker te beheren.

Als een geheim in een user-unit wordt gebruikt, versleutel het dan met `--user` (of `--uid=`) en zet het onder `~/.config/credstore.encrypted/`. Credentials die voor de system manager zijn versleuteld, kunnen niet door een user manager worden ontsleuteld, en andersom ook niet.

Om een unit te testen, herlaad systemd en start hem:

```bash
sudo systemctl daemon-reload
sudo systemctl start restic-backup.service
sudo journalctl -u restic-backup.service
```

Binnen een draaiende service toont `systemd-creds list` de naam, de grootte en de opslagstatus van elke credential (`secure` betekent geheugengebaseerd). `systemd-creds cat <name>` print daar de inhoud, wat handig is om een wrapper-script te debuggen zonder het versleutelde bestand op schijf aan te raken.

Controleer de systemd-versie op oudere servers. systemd-creds kwam in 250, versleuteling van user-credentials in 256, en 262 pint credentials aan de storage root key van de TPM om TPM-interposer-aanvallen af te weren.

## Waartegen dit beschermt

> **Dit beschermt geheimen in rust. Een dief die de hele laptop steelt kan hem nog steeds normaal opstarten, dus schijfversleuteling en toegangsbeheer in de firmware regelen dat geval.**

### Gedekt

- **Diefstal van schijf of back-up offline.** Geheimen in `/etc`, back-ups, snapshots en configuratierepositories staan als ciphertext. Een schijf die naar een andere machine wordt gekopieerd kan niet worden ontsleuteld omdat de TPM daar niet is.
- **Manipulatie van de bootketen.** Secure Boot weigert niet-ondertekende bootloaders en kernels. Met `--tpm2-pcrs=7` weigert de TPM te ontsleutelen wanneer Secure Boot uit staat of de sleutels afwijken.
- **Een andere kernel of UKI.** Vaste PCR 11-waarden of een ondertekend PCR-beleid beperken het ontsleutelen tot de kernel, initrd en commandoregel die jij hebt gebouwd.
- **Service-isolatie.** Elke unit krijgt alleen de credentials die hij declareert, in een geheugengebaseerde map zolang hij draait. De plaintext staat niet in zijn omgeving, unitbestand of procestabel.

### Niet gedekt

Een gestolen apparaat start nog steeds normaal op wanneer de TPM intact is, de bootketen ondertekend is en de PCR-waarden kloppen, dus `systemd-creds` ontsleutelt voor iedereen die het OS binnenkomt. Root in een draaiend systeem kan elke credential ontsleutelen en de credentials-map van elke unit lezen. Een gecompromitteerde servicegebruiker kan de credentials van die unit lezen. TPM-busprobes, kwaadaardige firmware en gestolen sbctl- of PCR-privésleutels vallen buiten het dreigingsmodel.

Twee lagen dekken de resterende risico's bij diefstal van het apparaat af:

- **Volledige schijfversleuteling met LUKS2.** Versleutel de root-, swap- en eventuele datapartities met een sterk wachtwoord. Als je LUKS2 automatisch ontgrendelt met de TPM, vereis dan een PIN (`systemd-cryptenroll --tpm2-with-pin=yes`) of houd de wachtwoordprompt. Alleen-TPM-auto-unlock zonder PIN laat een gestolen laptop zichzelf opstarten en legt de gegevens bloot.
- **BIOS/UEFI-beheerderswachtwoord.** Stel een supervisor-wachtwoord voor de firmware in en houd de opstartvolgorde op de interne schijf. Dat voorkomt dat iemand Secure Boot uitschakelt, de sleutels vervangt of een ander OS vanaf USB start. Het is toegangsbeheer, geen versleuteling, en op sommige moederborden wist een CMOS-reset of firmware-reflash het.

### Operationele afwegingen

Secure Boot-sleutels wijzigen, dbx bijwerken of Secure Boot uitschakelen verandert PCR 7, en credentials die tegen de oude waarde zijn versleuteld, ontsleutelen niet meer; opnieuw versleutelen vereist het oorspronkelijke geheim, dus bewaar het origineel in een wachtwoordmanager. De TPM wissen of de firmware resetten kan de sealing root van de TPM vernietigen, waardoor met de TPM versleutelde credentials onherstelbaar worden. Als je `--with-key=auto` gebruikt en `/var/lib/systemd/credential.secret` verliest of het OS opnieuw installeert zonder dat bestand te bewaren, worden de credentials ook onherstelbaar. Wil je credentials die een herinstallatie van het OS overleven en alleen van de TPM en het bootbeleid afhangen, gebruik dan expliciet `--with-key=tpm2`. Kernelupdates breken vaste PCR 11-bindingen, daarom is het de moeite waard om het ondertekende PCR-beleid één keer in te richten. Credentials zijn beperkt tot 1 MB per unit, dus houd ze beperkt tot wachtwoorden, tokens en sleutels.

## Afronden

Een werkende keten opzetten kost de eerste keer een middag: schrijf je eigen Secure Boot-sleutels in met `sbctl`, onderteken de UKI en systemd-boot, controleer met `sbctl verify` en versleutel daarna geheimen met `systemd-creds` met `--tpm2-pcrs=7` en eventueel een ondertekend PCR 11-beleid. Geef ze door aan units met `LoadCredentialEncrypted=` of sluit kleine geheimen in met `SetCredentialEncrypted=`, en de service leest een bestand uit `$CREDENTIALS_DIRECTORY`.

Er is geen extra daemon of geheimenopslag bij betrokken. Geheimen blijven versleuteld in back-ups en configuratiebeheer, en de plaintext bestaat alleen zolang de service die ze nodig heeft draait.
