---
title: Make G-Lab K-Pad Thorium (ShanWan ZD-V+) Controller Work as an Xbox Controller in Linux
date: 2026-11-22
summary: A €20 wired gamepad stuck in a degraded "Android mode" on Linux looked like a missing-driver problem. A usbmon capture exposed a firmware descriptor bug, and the real fix was holding X while plugging it in. Now Amazon Luna works properly.
tags:
  - Linux
  - USB
  - HID
  - Kernel
  - Reverse Engineering
---

I bought a The G-Lab K-Pad Thorium, a max €20 wired pad. On Windows it can show up as an Xbox controller after holding the Home button. On Linux it half-worked: no rumble, odd mappings, and the mode LED stuck on "Android", making it not work properly in Amazon Luna. Holding the mode (Home) button did nothing. The usual advice for pads like this is "write a driver", but I didn't have to.

## What the Hardware Actually Is

G-Lab doesn't make the pad. The official "driver" download is an InstallShield package that writes DirectInput registry keys and installs two force-feedback DLLs. Its strings name the real OEM: ShanWan, model BM-575S, USB vendor `2563`. The Thorium is a ShanWan ZD-V+ in a French box, and the website doesn't mention Linux as an officially supported OS.

## What Linux Sees

dmesg tells the story in three lines:

```text
usb 3-2: New USB device found, idVendor=2563, idProduct=0575   (PS3/PC Gamepad)
usbhid 3-2:1.0: can't add hid device: -110
usb 3-2: New USB device found, idVendor=2563, idProduct=0526   (Android Gamepad)
```

The pad starts in PC mode. The HID probe times out. The firmware concludes the host is broken, disconnects, and re-enumerates in Android mode. That's the degraded one: its HID descriptor has no rumble report at all, the triggers appear as "gas" and "brake" axes, and the home button becomes a keyboard key. Once it falls back, no button press brings it back. Replugging just falls back again.

The ArchWiki documents this exact fallback for other ShanWan revisions and prescribes `usbcore.quirks` boot parameters. I added them, verified they were active, and watched the identical failure. Wrong revision, wrong fix.

## The Smoking Gun

I loaded `usbmon` and captured the bus during a replug. PC-mode enumeration is clean until the report descriptor fetch:

- The config descriptor advertises a **137-byte** HID report descriptor.
- The device returns **97 bytes**, with USB success status.
- Linux's `usbhid` treats short reads as failures and retries, four times.
- About five seconds in, the pad gives up and disconnects. The retries die with it.

A firmware bug: the advertised length doesn't match what the pad serves. Windows evidently accepts the 97 bytes and moves on. Linux insists on 137, and the pad's patience timer expires during the retries. The `-110` was never a missing driver. It was a race between a retry loop and a firmware timeout.

## Chasing the Healthy Mode

On Windows the pad reports as an Xbox One controller, so the firmware has a working XInput personality. The kernel's `xpad` driver already speaks that protocol, rumble included, and on Arch it's a loadable module. The question became: how does the pad decide which personality to show?

First suspect: Windows asks every device for string descriptor `0xEE` (the "MSFT100" MS OS descriptor). Linux never does. If the pad used that query to detect Windows, I could replicate it. A small libusb probe got an empty response. Hypothesis dead.

Then the buttons. An earlier log showed a long home press causing a full USB re-enumeration, so buttons clearly reach the mode logic. I tried holding buttons **while plugging in**:

- **Nothing, Home, or A**: PC mode, then the usual fallback.
- **B**: Android mode, directly.
- **X**: Xbox 360 mode, `045e:028e`.

X straps XInput. The pad enumerates as a Microsoft Xbox 360 controller (manufacturer string still says SHANWAN), `xpad` binds instantly, and the device exposes both sticks, independent analog triggers, the guide button, and force feedback. No fallback, no errors.

## The Fix

Hold X while plugging the pad in. Keep holding a few seconds. That's the whole fix. No driver, no kernel patch, no config file. The quirks I added along the way are unnecessary and can be removed.
