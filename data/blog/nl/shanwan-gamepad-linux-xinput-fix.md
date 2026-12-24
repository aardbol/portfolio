---
title: G-Lab K-Pad Thorium (ShanWan ZD-V+)-controller als Xbox-controller laten werken in Linux
date: 2026-11-22
summary: Een bedrade gamepad van €20 die op Linux in een verslechterde "Android-modus" bleef steken, leek een probleem met een ontbrekend stuurprogramma. Een usbmon-opname bracht een firmware-descriptorfout aan het licht, en de echte oplossing was X ingedrukt houden tijdens het aansluiten. Nu werkt Amazon Luna naar behoren.
tags:
  - Linux
  - USB
  - HID
  - Kernel
  - Reverse Engineering
---

Ik kocht een G-Lab K-Pad Thorium, een bedrade gamepad van maximaal €20. Op Windows kan hij als Xbox-controller verschijnen nadat je de Home-knop ingedrukt houdt. Op Linux werkte hij maar half: geen rumble, vreemde mappings en de modus-LED bleef op "Android" staan, waardoor hij niet goed werkte in Amazon Luna. De modusknop (Home) ingedrukt houden deed niets. Het gebruikelijke advies voor dit soort gamepads is "schrijf een driver", maar dat hoefde ik niet te doen.

## Wat de hardware echt is

G-Lab maakt de gamepad niet zelf. De officiële "driver"-download is een InstallShield-pakket dat DirectInput-registersleutels schrijft en twee force-feedback-DLL's installeert. De strings daarin noemen de echte OEM: ShanWan, model BM-575S, USB-vendor `2563`. De Thorium is een ShanWan ZD-V+ in een Franse verpakking, en de website noemt Linux niet als officieel ondersteund besturingssysteem.

## Wat Linux ziet

dmesg vertelt het verhaal in drie regels:

```text
usb 3-2: New USB device found, idVendor=2563, idProduct=0575   (PS3/PC Gamepad)
usbhid 3-2:1.0: can't add hid device: -110
usb 3-2: New USB device found, idVendor=2563, idProduct=0526   (Android Gamepad)
```

De gamepad start in de pc-modus. De HID-probe loopt vast. De firmware concludeert dat de host kapot is, verbreekt de verbinding en enumereert opnieuw in de Android-modus. Dat is de verslechterde modus: de HID-descriptor heeft helemaal geen rumble-rapport, de triggers verschijnen als "gas"- en "rem"-assen en de home-knop wordt een toetsenbordtoets. Zodra hij terugvalt, brengt geen enkele knopdruk hem terug. Opnieuw aansluiten zorgt alleen maar voor een nieuwe terugval.

De ArchWiki beschrijft deze exacte terugval voor andere ShanWan-revisies en schrijft `usbcore.quirks`-bootparameters voor. Ik heb ze toegevoegd, gecontroleerd dat ze actief waren en dezelfde fout zien optreden. Verkeerde revisie, verkeerde oplossing.

## Het bewijsstuk

Ik heb `usbmon` geladen en de bus vastgelegd tijdens het opnieuw aansluiten. De enumeratie in de pc-modus verloopt netjes totdat de report descriptor wordt opgehaald:

- De config-descriptor kondigt een **137-byte** HID-reportdescriptor aan.
- Het apparaat retourneert **97 bytes**, met USB-successtatus.
- Linux' `usbhid` behandelt korte reads als fouten en probeert het vier keer opnieuw.
- Na ongeveer vijf seconden geeft de gamepad het op en verbreekt de verbinding. De herhaalpogingen sterven mee.

Een firmwarefout: de aangekondigde lengte komt niet overeen met wat de gamepad levert. Windows accepteert blijkbaar de 97 bytes en gaat verder. Linux staat op 137 en de geduldstimer van de gamepad loopt af tijdens de herhaalpogingen. Die `-110` was nooit een ontbrekend stuurprogramma. Het was een race tussen een herhaallus en een firmware-time-out.

## Op zoek naar de gezonde modus

Op Windows meldt de gamepad zich als Xbox One-controller, dus de firmware heeft een werkende XInput-persoonlijkheid. De `xpad`-driver van de kernel spreekt dat protocol al, inclusief rumble, en op Arch is het een laadbare module. De vraag werd: hoe bepaalt de gamepad welke persoonlijkheid hij toont?

Eerste verdachte: Windows vraagt elk apparaat om stringdescriptor `0xEE` (de "MSFT100" MS OS-descriptor). Linux doet dat nooit. Als de gamepad die query gebruikte om Windows te herkennen, kon ik het nadoen. Een kleine libusb-probe kreeg een lege reactie. Hypothese ten dode opgeschreven.

Toen de knoppen. Een eerdere log liet zien dat een lange indruk op Home een volledige USB-her-enumeratie veroorzaakte, dus knoppen bereiken duidelijk de moduslogica. Ik probeerde knoppen **ingedrukt te houden tijdens het aansluiten**:

- **Niets, Home of A**: pc-modus, gevolgd door de gebruikelijke terugval.
- **B**: Android-modus, direct.
- **X**: Xbox 360-modus, `045e:028e`.

X activeert XInput. De gamepad enumereert als Microsoft Xbox 360-controller (de fabrikantstring zegt nog steeds SHANWAN), `xpad` bindt onmiddellijk en het apparaat biedt beide sticks, onafhankelijke analoge triggers, de guide-knop en force feedback. Geen terugval, geen fouten.

## De oplossing

Houd X ingedrukt terwijl je de gamepad aansluit. Blijf een paar seconden vasthouden. Dat is de hele oplossing. Geen driver, geen kernelpatch, geen configuratiebestand. De quirks die ik onderweg heb toegevoegd, zijn overbodig en kunnen worden verwijderd.
