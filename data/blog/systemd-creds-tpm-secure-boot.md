---
title: Encrypt Secrets with systemd-creds, TPM2 and Secure Boot
date: 2026-12-22
summary: Secrets on Linux usually end up in plaintext env files or unit files. systemd-creds encrypts them at rest, sealed to the TPM2 and optionally to Secure Boot PCRs. Set up Secure Boot with sbctl, bind credentials to it, and pass them to systemd units only when a service starts.
tags:
  - Linux
  - systemd
  - TPM
  - Secure Boot
  - sbctl
  - Security
---

Most services still get their secrets from a plaintext file: `/etc/restic/env`, an `EnvironmentFile=` in a unit, or worse, baked into a container image. Permissions keep other users out, but the secret is still sitting in backups, disk snapshots and configuration repositories. A stolen disk exposes all of it.

`systemd-creds` takes a different approach. It encrypts a credential with AES256-GCM using a key derived from the machine's TPM2 chip, a root-only file on the OS installation, or both. The ciphertext is safe to keep in `/etc`, backups and config management. systemd decrypts it when a unit starts and hands the service a read-only file in a memory-backed directory.

TPM encryption alone is not tied to your boot chain. Unless you add PCR policy, any OS booted on that same machine can ask the TPM to decrypt the credential. That is where Secure Boot comes in: sign your boot chain, bind the credential to the Secure Boot policy in PCR 7, and optionally pin the exact unified kernel image (UKI) through PCR 11 or a signed PCR policy.

This walkthrough follows my setup: Arch Linux, systemd-boot with a UKI, `sbctl` for Secure Boot, and systemd 262. The systemd-creds parts work on any systemd 250+ distribution; only the boot and UKI steps need adapting. Commands that touch `/etc`, EFI variables or TPM devices need root.

## Setting Up Secure Boot with sbctl

`sbctl` creates your own Platform Key, KEK and db keys, enrolls them in the firmware, signs EFI binaries, and remembers signed files so they get re-signed after updates.

Start by checking what the machine currently has:

```bash
bootctl status
sbctl status
systemd-analyze has-tpm2
```

`bootctl status` should show UEFI firmware, `TPM2 Support: yes` and that you are booting a UKI from `/EFI/Linux/`. `sbctl status` shows the Secure Boot and Setup Mode state. `systemd-analyze has-tpm2` should print `yes` followed by the available TPM features.

Before touching keys: keep a rescue USB, make sure you can enter firmware setup and disable Secure Boot, and back up the keys after creating them. If the machine has Windows with BitLocker, save the BitLocker recovery key. If root is unlocked through TPM2 with a PCR 7 policy, replacing the Secure Boot keys changes PCR 7, so you will need to re-enroll the LUKS key afterwards.

### Enroll your own keys

Reboot into firmware setup and delete the existing Secure Boot keys or choose the option to enter Setup Mode. On some boards this is called "Reset to Setup Mode" or "Delete all Secure Boot variables". Then reboot and confirm:

```bash
sbctl status
```

It should report `Setup Mode: Enabled` and `Secure Boot: Disabled`. Now create and enroll the keys:

```bash
sudo sbctl create-keys
sudo sbctl enroll-keys --microsoft --firmware-builtin
```

`create-keys` writes the PK, KEK and db keys under `/var/lib/sbctl/keys`. Copy that directory somewhere safe, encrypted and offline if possible. You need those keys to sign future kernels and bootloader updates, and losing them means re-enrolling a new set.

Both flags are optional. `--microsoft` adds Microsoft's UEFI certificates to the trusted stores, and `--firmware-builtin` copies the OEM certificates from the firmware defaults. The command above keeps both, which is the conservative choice. Without them, only your own key is trusted, so anything signed by Microsoft or the OEM can fail validation: option ROMs (GPU firmware, network boot ROMs, RAID controllers, docks) that the firmware runs before Linux starts, a Windows dual boot, and some vendor firmware updates or recovery tools. Kernel drivers such as `amdgpu` or `i915` do not depend on those certificates; they load after the kernel has booted.

Leaving both flags out gives a stricter trust model. If you have no Windows, no discrete GPU that relies on its option ROM for display, and firmware updates work with only your keys, that is fine. A middle ground is `--microsoft` alone, or enrolling individual option ROM hashes from the TPM event log.

On some firmware, existing efivar files are immutable and sbctl refuses to overwrite them. It prints the paths, and `chattr -i` on those files lets enrollment continue. That is separate from the flags above; it only comes up when the firmware keeps the old KEK or db after entering Setup Mode.

### Sign the boot chain

The UKI contains the kernel and initrd, so sign it and save it to the sbctl database:

```bash
sudo sbctl sign -s /boot/EFI/Linux/arch-linux.efi
```

If you have a fallback UKI or more kernels, sign those too. The `sbctl` package ships a pacman hook (`zz-sbctl.hook`) that runs `sbctl sign-all` when upgrades touch kernels, EFI binaries or `/boot`, which re-signs rebuilt UKIs after a kernel update.

systemd-boot is also an EFI binary and needs a valid signature. Signing the copy on the ESP directly breaks when `systemd-boot-update.service` replaces it, so sign the copy in `/usr/lib` and let bootctl copy the signed version:

```bash
sudo sbctl sign -s \
  -o /usr/lib/systemd/boot/efi/systemd-bootx64.efi.signed \
  /usr/lib/systemd/boot/efi/systemd-bootx64.efi
sudo bootctl update
sudo systemctl enable --now systemd-boot-update.service
```

On Arch, `systemd-boot-update.service` is usually enabled already. It runs `bootctl update` at boot, which copies the `.signed` binary to the ESP.

If there are other EFI tools on the ESP, such as memtest or an EFI shell, sign them as well. Then verify:

```bash
sudo sbctl verify
```

Every file that is part of the boot path should show as signed. The pacman hook only runs on package transactions. After running `sudo mkinitcpio -P` manually, run `sudo sbctl sign-all` yourself.

### Turn on Secure Boot

Reboot into firmware setup and enable Secure Boot, then boot normally. Afterwards:

```bash
sbctl status
bootctl status
```

`sbctl status` should show `Setup Mode: Disabled` and `Secure Boot: Enabled`. `bootctl status` should say `Secure Boot: enabled (user)` and `Measured UKI: yes`. If the machine does not boot, disable Secure Boot in firmware setup and restore the previous keys; the rescue USB is there for that case.

## How systemd-creds Works

Encrypted credentials are produced by `systemd-creds encrypt`. The output is Base64 encoded ciphertext, authenticated as well as encrypted. The credential name is embedded in it too, so a credential encrypted as `restic-password` cannot be renamed and used as `api-token`.

Which key protects the ciphertext is selected with `--with-key=`:

- `host` uses `/var/lib/systemd/credential.secret`, a root-only random key on the OS installation. It works without a TPM, but a full copy of the disk and that file can be decrypted elsewhere.
- `tpm2` derives the key inside the TPM2 chip and seals it to the TPM's storage root key. The credential can only be decrypted on that machine, and no host key is needed. This is also the mode usable from the initrd.
- `host+tpm2`, or `auto` (the default), requires both the TPM and the local installation. On a typical system with a TPM and a persistent `/var`, `auto` chooses this.

None of those modes binds decryption to the boot state by default. The `--tpm2-pcrs=` option is what does that. Without it, the TPM part is unsealed with no PCR checks: any OS booted on the machine can use the TPM, and with access to the host key can decrypt the credential.

PCRs are the TPM's measurement registers. The relevant ones here are PCR 7, which holds the Secure Boot policy (enabled state and the enrolled PK, KEK and db/dbx keys), and PCR 11, where systemd-stub measures the UKI's kernel, initrd, command line and other sections. Add `--tpm2-pcrs=7` to tie decryption to Secure Boot staying on with your keys. Add PCR 11 to tie it to the exact booted UKI.

Every kernel or initrd rebuild changes PCR 11. Fixed values (`--tpm2-pcrs=7+11`) mean re-encrypting every secret after each kernel update. For UKIs, a signed PCR policy fixes that: the UKI carries a signature of its expected PCR 11 values signed with a separate PCR key, and systemd-creds accepts any measurement with a valid signature from the public key it was given. The booted UKI can change after an update, while the public key stays the same.

You can inspect the current values and PCR names with:

```bash
systemd-analyze pcrs
```

## Encrypting a Secret

Create the encrypted credential store and encrypt a secret without writing the plaintext to disk:

```bash
sudo install -d -m 0700 /etc/credstore.encrypted
umask 077
systemd-ask-password -n "Restic password: " | \
  sudo systemd-creds encrypt --name=restic-password \
    --with-key=auto --tpm2-pcrs=7 \
    - /etc/credstore.encrypted/restic-password
```

You do not need to run `sudo systemd-creds setup` first; the host key is created on demand the first time a credential needs it. The command above reads the password from the terminal, encrypts it as the credential `restic-password`, and writes the ciphertext to the file of the same name. The `--tpm2-pcrs=7` argument binds the TPM policy to the Secure Boot state. Without it, turning Secure Boot off or booting another OS would not stop decryption.

Verify that it decrypts on the current, correctly booted system:

```bash
sudo systemd-creds decrypt /etc/credstore.encrypted/restic-password
```

This prints the plaintext to your terminal, so clear the screen if that matters. You can also test it the way a unit will use it:

```bash
sudo systemd-run --pipe --wait \
  -p LoadCredentialEncrypted=restic-password:/etc/credstore.encrypted/restic-password \
  systemd-creds cat restic-password
```

If you boot without Secure Boot or with different Secure Boot keys, both commands should fail because PCR 7 no longer matches. If either still succeeds, the PCR binding is not working as expected.

### Optional: Pinning the UKI without breaking on updates

Skip this section if binding to PCR 7 is enough. To also require a UKI built by you, add a signed PCR policy on PCR 11. On Arch, install `systemd-ukify`. mkinitcpio automatically hands UKI creation to ukify when it is installed and passes `/etc/kernel/uki.conf` to it.

Generate a separate PCR signing key pair:

```bash
sudo ukify genkey \
  --pcr-private-key=/etc/systemd/tpm2-pcr-private-key.pem \
  --pcr-public-key=/etc/systemd/tpm2-pcr-public-key.pem
```

Add the signing policy to `/etc/kernel/uki.conf`:

```ini
[UKI]
PCRPKey=/etc/systemd/tpm2-pcr-public-key.pem

[PCRSignature:system]
PCRPrivateKey=/etc/systemd/tpm2-pcr-private-key.pem
PCRPublicKey=/etc/systemd/tpm2-pcr-public-key.pem
```

Do not set `SecureBootPrivateKey` or `SecureBootCertificate` in this file when using `sbctl`; sbctl signs the finished UKI with its own db key. Rebuild and re-sign, then check that the UKI contains the policy sections:

```bash
sudo mkinitcpio -P
sudo sbctl sign-all
ukify inspect /boot/EFI/Linux/arch-linux.efi
```

The output should list `.pcrsig` and `.pcrpkey` sections. Those sections make systemd-stub place the signature and public key in `/run/systemd/tpm2-pcr-signature.json` and `/run/systemd/tpm2-pcr-public-key.pem` at boot.

Re-encrypt the credential with the signed policy and PCR 7:

```bash
systemd-ask-password -n "Restic password: " | \
  sudo systemd-creds encrypt --name=restic-password \
    --with-key=auto --tpm2-pcrs=7 \
    --tpm2-public-key=/etc/systemd/tpm2-pcr-public-key.pem \
    --tpm2-public-key-pcrs=11 \
    - /etc/credstore.encrypted/restic-password
```

If the public key is at the default `/etc/systemd/tpm2-pcr-public-key.pem`, systemd finds it automatically, and PCR 11 is the default for signed policies.

The PCR private key is now as sensitive as the sbctl keys. Anyone who has it can sign measurements for a modified UKI and unlock the credential. Keep it readable only by root, back it up with the sbctl keys, or move it to a hardware token using ukify's OpenSSL signing provider support.

## Passing Credentials to a systemd Unit

In a unit, load the encrypted credential with `LoadCredentialEncrypted=` in the `[Service]` section. systemd decrypts it as the manager (root), then creates a read-only, memory-backed copy for the service process, owned by the service user with mode `0400`, exposed at `$CREDENTIALS_DIRECTORY/<name>`. The directory is removed when the service stops. The service never needs access to the TPM, the host key or the ciphertext.

Here is a restic backup unit that receives its password and repository as separate credentials. Encrypt the repository URL with the same command under the name `restic-repository`.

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

`%d` expands to the credentials directory, so the programs only need to be told the path to each file. In a script, use `$CREDENTIALS_DIRECTORY` instead. Restic reads the paths from its `_FILE` environment variables.

The explicit `name:/path` form makes a missing encrypted file fail the unit. There is also a shorthand, `LoadCredentialEncrypted=restic-password`, that searches `/etc/credstore.encrypted/`, `/run/credstore.encrypted/` and `/usr/lib/credstore.encrypted/` for a file with that name. It is convenient, but a missing credential there is not fatal, so for secrets the unit cannot run without, the explicit path is safer.

For a single secret and a small unit, `SetCredentialEncrypted=` embeds the ciphertext directly in the unit file:

```bash
systemd-ask-password -n "API token: " | \
  sudo systemd-creds encrypt --name=api-token \
    --with-key=auto --tpm2-pcrs=7 -p - -
```

Paste the resulting `SetCredentialEncrypted=api-token: ...` line into `[Service]`. Unit files are world-readable, but ciphertext is safe to expose there; it is still tied to the machine, the TPM and the credential name. The downside is that the unit file and its diffs fill up with Base64, so for multiple or frequently rotated secrets the separate `LoadCredentialEncrypted=` files are easier to manage.

If a secret is used in a user unit, encrypt it with `--user` (or `--uid=`) and put it under `~/.config/credstore.encrypted/`. Credentials encrypted for the system manager cannot be decrypted by a user manager, and the reverse is also true.

To test a unit, reload systemd and start it:

```bash
sudo systemctl daemon-reload
sudo systemctl start restic-backup.service
sudo journalctl -u restic-backup.service
```

Inside a running service, `systemd-creds list` shows each credential's name, size and backing store state (`secure` means memory-backed). `systemd-creds cat <name>` prints its contents there, which is handy for debugging a wrapper script without touching the encrypted file on disk.

Check the systemd version on older servers. systemd-creds landed in 250, user credential encryption in 256, and 262 pins credentials to the TPM's storage root key to defend against TPM interposer attacks.

## What This Protects Against

> **This protects secrets at rest. A thief who steals the whole laptop can still boot it normally, so disk encryption and firmware access control handle that case.**

### Covered

- **Offline disk and backup theft.** Secrets in `/etc`, backups, snapshots and config repositories are ciphertext. A disk copied to another machine fails to decrypt because the TPM is not there.
- **Boot tampering.** Secure Boot rejects unsigned bootloaders and kernels. With `--tpm2-pcrs=7`, the TPM refuses to unseal when Secure Boot is off or its keys differ.
- **A different kernel or UKI.** Fixed PCR 11 values or a signed PCR policy restrict unsealing to the kernel, initrd and command line you built.
- **Service isolation.** Each unit gets only the credentials it declares, in a memory-backed directory while it runs. The plaintext is not in its environment, unit file or process table.

### Not covered

A stolen device that boots normally still has the TPM, the signed boot chain and matching PCR values, so `systemd-creds` will decrypt for anyone who gets into the OS. Root in a running system can decrypt every credential and read any unit's credentials directory. A compromised service user can read that unit's credentials. TPM bus probing, malicious firmware and stolen sbctl or PCR private keys are outside this threat model.

Two layers cover the remaining device-theft risks:

- **LUKS2 full-disk encryption.** Encrypt root, swap and any data partitions with a strong passphrase. If you auto-unlock LUKS2 with the TPM, require a PIN (`systemd-cryptenroll --tpm2-with-pin=yes`) or keep the passphrase prompt. TPM-only auto-unlock with no PIN lets a stolen laptop boot itself and exposes the data.
- **BIOS/UEFI admin password.** Set the firmware supervisor password and keep the boot order on the internal disk. This stops someone from disabling Secure Boot, replacing its keys or booting another OS from USB. It is access control, not encryption, and on some boards a CMOS reset or firmware reflash clears it.

### Operational trade-offs

Changing Secure Boot keys, updating dbx or disabling Secure Boot changes PCR 7, and credentials encrypted against the old value stop decrypting; re-encrypting needs the original secret, so keep the original in a password manager. Clearing the TPM or resetting the firmware can destroy the TPM's sealing root, making TPM-encrypted credentials unrecoverable. If you use `--with-key=auto` and lose `/var/lib/systemd/credential.secret` or reinstall the OS without keeping it, the credentials become unrecoverable too. If you want credentials that survive an OS reinstall and depend only on the TPM and the boot policy, use `--with-key=tpm2` explicitly. Kernel updates break fixed PCR 11 bindings, which is why the signed PCR policy is worth setting up once. Credentials are capped at 1 MB per unit, so keep them to passwords, tokens and keys.

## Wrapping Up

Getting a working chain takes an afternoon the first time: enroll your own Secure Boot keys with `sbctl`, sign the UKI and systemd-boot, verify with `sbctl verify`, then encrypt secrets with `systemd-creds` using `--tpm2-pcrs=7` and, optionally, a signed PCR 11 policy. Pass them to units with `LoadCredentialEncrypted=` or embed small ones with `SetCredentialEncrypted=`, and the service reads a file from `$CREDENTIALS_DIRECTORY`.

No extra daemon or secret store is involved. Secrets stay encrypted in backups and config management, and the plaintext only exists while the service that needs it is running.
