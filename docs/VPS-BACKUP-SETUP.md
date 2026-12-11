# Off-site backup copy on your own server (KVM2 VPS)

This guide sets up the **second copy of every backup** on your own KVM2 VPS. It assumes the VPS runs Ubuntu (or another Linux)
and that you reach it over SSH. Follow it once, in order. Allow about an hour.

> **These steps have never been run on a server.** They were written from the code and from the OpenSSH documentation. No
> command for the VPS in this guide has been tried on a server, and the gate script of section 4 has only been tested on a PC
> against the commands the Aceva server builds, never under a real SSH server (and not on Ubuntu 26.04). Run one command at
> a time, compare what you see with what is expected, stop at the first difference, and correct this file with what you find.

> **The VPS is shared with other live websites** (`docs/DEPLOY-VPS-KVM2.md`, section 0.2). This guide therefore changes
> **no firewall rule**, runs **no `apt upgrade`**, installs nothing, and changes **no SSH setting for anybody but the new backup
> user**: the only SSH change is one `Match User acevabackup` block (section 4). Anything else is separate, planned work.

Two kinds of commands appear:

* **PC**: Windows PowerShell on the computer that runs the Aceva server (the one with the backup folder, for example
  `D:\aceva-backups`). Open a normal PowerShell window (not "as administrator" unless it says so).
* **VPS**: the Linux command line of the VPS, as your own admin user (the one that may use `sudo`).

Replace `YOUR_SERVER` with the VPS's IP address (or its name), and keep `acevabackup` and `/srv/aceva-backups` unless you
have a reason to change them.

> **Warning: if the Aceva application is ever hosted on this same VPS, this copy is NOT off-site.** One failed disk, one
> break-in or one cancelled account would take the application and the copy together. In that case you need a **second
> location** (another server, in another place or with another provider). The program refuses the address of the computer it runs
> on (`localhost`, `127.0.0.1`), but it cannot tell that a public address is its own. The deploy plan puts Aceva itself on the
> shared KVM2 (`docs/DEPLOY-VPS-KVM2.md`): for that installation, **another machine must hold the off-site copy.**

## 0. How it works

After each backup succeeds, the Aceva server sends the same three files to the VPS: the database copy and the files copy
(both **encrypted**) and the small manifest (plain text: sizes, checksums, a fingerprint of the key, never a key or a
password). It uses the OpenSSH client of Windows (`ssh` and `scp`), logs in with a key made only for this, and accepts only
the VPS's **pinned** host key. Each file is sent under a temporary name, its SHA-256 is compared on the VPS, and only then does
it get its final name. A file is never replaced. When the server removes an old backup (30 daily and 12 monthly copies are
kept), it removes exactly those three files from the VPS too, and nothing else.

**The VPS never gets the backup encryption key** (`BACKUP_ENCRYPTION_KEY`). Never put it there. Someone who breaks into the VPS
sees only encrypted files.

You need first: backups already working on the PC (`docs/SETUP.md`, "Module 12 setup", section 3).

## 1. VPS: a separate user only for the backups

Log in to the VPS as your admin user (SSH, or the provider's **web console** in the control panel). Create a user only for
backups. It gets **no password** (it can log in only with the key), **no sudo**, and the plain shell `/bin/sh`.

```bash
sudo adduser --disabled-password --shell /bin/sh --gecos "Aceva backups" acevabackup
id acevabackup          # the list of groups must NOT contain "sudo"
```

The user alone is **not** limited: a Linux user with a key can run any command that user is allowed to run. What limits
this one is set up in **section 4**. Do not give the public key to the server before that section.

Never use `root` for the backups (the Aceva server refuses it).

## 2. VPS: the backup folder

```bash
sudo mkdir -p /srv/aceva-backups
sudo chown acevabackup:acevabackup /srv/aceva-backups
sudo chmod 700 /srv/aceva-backups
ls -ld /srv/aceva-backups      # drwx------ ... acevabackup acevabackup
```

The Aceva server makes the folders `db`, `files` and `manifest` inside it by itself. The folder name may use letters, digits,
`.`, `_` and `-` only (no spaces).

## 3. PC: make a key pair only for this

On the PC, as **the Windows user that runs the Aceva server**:

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.ssh" | Out-Null
ssh-keygen -t ed25519 -C "aceva-backup" -f "$env:USERPROFILE\.ssh\aceva_backup_ed25519"
```

When it asks for a passphrase, **press Enter twice** (no passphrase). The server uses the key on its own at night, so nobody is
there to type one. The key is protected by the file permissions of your user folder instead.

You now have two files:

| File | What it is |
|---|---|
| `aceva_backup_ed25519` | the **private** key. It stays on this PC, in your `.ssh` folder |
| `aceva_backup_ed25519.pub` | the **public** key. This one goes to the VPS |

Rules for the **private** key: keep it only in `C:\Users\<you>\.ssh\` (drive C: is fine, it is tiny). Never email it, never
paste it into a chat, never put it in the project folder, in `FILE_STORAGE_ROOT`, on drive D: (where other Windows accounts may
read it, and ssh then refuses it) or in a shared folder. If it is ever lost or copied by someone else, make a new one
(section 12). Check who can read it:

```powershell
icacls "$env:USERPROFILE\.ssh\aceva_backup_ed25519"
```

Only your own user, `NT AUTHORITY\SYSTEM` and `BUILTIN\Administrators` should be listed. If the server runs as another Windows
account (a service), that account needs the key in its own folder, with the same kind of permissions.

## 4. VPS: install the public key so that it can only do the backup

Four things together limit the key. All of them are needed:

* the key file belongs to **root**, so the backup user cannot add a key or remove a limit;
* the user's home belongs to **root**, so it cannot plant a start-up file;
* every connection is forced into one root-owned **gate script** (`ForceCommand`), which allows file transfer (SFTP) and the
  backup commands only;
* scheduled jobs are refused to the user.

**Before you change anything:** keep this admin session open until the end of this section, and have the provider's **web
console** open too. It is your way back in.

### A. Look first (changes nothing)

```bash
sudo sshd -T | grep -i '^subsystem'        # expected: subsystem sftp /usr/lib/openssh/sftp-server
sudo sshd -T | grep -iE '^(allowusers|allowgroups|denyusers|denygroups) '      # expected: nothing
ls -ld /etc/ssh/authorized_keys            # expected: "No such file or directory"
grep -nE '^[[:space:]]*(Match|Include)' /etc/ssh/sshd_config
command -v bash sh sha256sum ln rm mkdir df
ls -l /usr/lib/openssh/sftp-server
ln --help | grep -- --no-target-directory  # "ln -T" must exist
```

* The text after `subsystem sftp ` must be the `SFTP_REQUEST` line of the gate script below. If it differs (for example
  `internal-sftp`, or a path with options), put exactly that text there.
* If `allowusers` or `allowgroups` shows anything, **stop**: letting the new user in would change SSH for everybody.
* If `/etc/ssh/authorized_keys` already exists, **stop** and find out who uses it.

Save how SSH treats the people who log in today, so you can prove afterwards that nothing changed for them. Put in your
admin user, `root`, and every user the other websites are deployed with (for example `deploy`; leave out a name that does
not exist):

```bash
for u in YOUR_ADMIN_USER root deploy; do
  sudo sshd -T -C user=$u,host=localhost,addr=127.0.0.1 | sudo tee /root/aceva-sshd-before-$u.txt >/dev/null
done
```

### B. The key, in a file that only root can change

On the PC, print the public key and copy the whole line:

```powershell
Get-Content "$env:USERPROFILE\.ssh\aceva_backup_ed25519.pub"
```

On the VPS (these commands touch only the new user and its key file):

```bash
sudo usermod -s /bin/sh acevabackup
sudo chown -R root:root /home/acevabackup
sudo chmod -R go-w /home/acevabackup
sudo chmod 755 /home/acevabackup
sudo rm -f /home/acevabackup/.ssh/authorized_keys /home/acevabackup/.ssh/authorized_keys2 /home/acevabackup/.ssh/rc
sudo install -d -m 755 -o root -g root /etc/ssh/authorized_keys
sudo nano /etc/ssh/authorized_keys/acevabackup
```

Paste the line and put `restrict ` in front of it, so it reads (all on **one** line):

```
restrict ssh-ed25519 AAAAC3Nz...your key... aceva-backup
```

`restrict` turns off port forwarding, agent forwarding, X11, an interactive terminal and `~/.ssh/rc` for this key.

**Optional:** only accept the key from your office. Use this **only** if your office has a fixed public IP address (ask your
internet provider). If the address changes, the off-site copy stops until you change this line.

```
restrict,from="198.51.100.23" ssh-ed25519 AAAAC3Nz...your key... aceva-backup
```

Save (Ctrl+O, Enter, Ctrl+X), then:

```bash
sudo chown root:root /etc/ssh/authorized_keys/acevabackup
sudo chmod 644 /etc/ssh/authorized_keys/acevabackup
```

### C. The gate script

Run `sudo nano /usr/local/bin/aceva-backup-gate` and paste all of it. If your backup folder is not `/srv/aceva-backups`,
change the `ROOT` line (it must be the same as `BACKUP_OFFSITE_SSH_PATH`). It allows exactly the commands the Aceva server
builds (`backend/src/backup/offsite/offsite-commands.ts`; a test in the code compares the two).

```bash
#!/bin/bash -p
# aceva-backup-gate: the ONLY thing the Aceva backup key can run on this server.
# sshd starts it for every connection of the backup user (ForceCommand) and puts what the client asked for in
# SSH_ORIGINAL_COMMAND. It allows file transfer (SFTP) and the fixed commands of the Aceva server
# (backend/src/backup/offsite/offsite-commands.ts) on files inside the backup folder. Everything else is refused.
# It must belong to root (root:root, mode 755): the backup user must never be able to change it.

ROOT=/srv/aceva-backups                        # the same folder as BACKUP_OFFSITE_SSH_PATH
SFTP_REQUEST='/usr/lib/openssh/sftp-server'    # exactly what sshd shows after "subsystem sftp " (section 4, step A)
SFTP_SERVER=/usr/lib/openssh/sftp-server       # the SFTP program itself

export LC_ALL=C PATH=/usr/bin:/bin

deny() {
  echo 'aceva-backup-gate: refused (this key can only do the Aceva backup copy)' >&2
  exit 126
}

cmd=${SSH_ORIGINAL_COMMAND-}

# 1. File transfer (scp sends and downloads through it).
if [[ $cmd == "$SFTP_REQUEST" ]]; then exec "$SFTP_SERVER"; fi

# 2. The backup commands: one line of a sensible length.
[[ -n $cmd && ${#cmd} -le 8000 && $cmd != *$'\n'* ]] || deny

# A file the Aceva server may name: in db/, files/ or manifest/, or the test file of its check command.
allowed_file() {
  [[ $1 == "$ROOT"/* ]] || return 1
  local name=${1#"$ROOT"/}
  [[ $name =~ ^(db|files|manifest)/[A-Za-z0-9][A-Za-z0-9._-]*$ ]] ||
    [[ $name =~ ^aceva-offsite-check-[0-9a-f]{12}\.tmp(\.partial-[0-9a-f]{12})?$ ]]
}

# Runs the command only when it is, character for character, the text this script built itself from checked paths.
run_if() {
  if [[ $cmd == "$1" ]]; then exec /bin/sh -c "$1"; fi
}

# The texts between single quotes, in order.
paths=()
rest=$cmd
quoted="^[^']*'([^']*)'(.*)\$"
while [[ $rest =~ $quoted ]]; do
  paths+=("${BASH_REMATCH[1]}")
  rest=${BASH_REMATCH[2]}
done
first=${paths[0]-}
second=${paths[1]-}

# a) prepare the folders, check the folder, free space
run_if "test -d '$ROOT' && test -w '$ROOT' && mkdir -p -- '$ROOT/db' '$ROOT/files' '$ROOT/manifest'"
run_if "test -d '$ROOT' && test -w '$ROOT'"
run_if "df -Pk -- '$ROOT'"

# b) look at one file; c) its checksum
if allowed_file "$first"; then
  run_if "if test -e '$first' || test -L '$first'; then sha256sum -- '$first'; else echo missing; fi"
  run_if "sha256sum -- '$first'"
fi

# d) give a checked temporary file its final name
if allowed_file "$second" && [[ $first == "$second".partial-* && ${first#"$second".partial-} =~ ^[0-9a-f]{12}$ ]]; then
  run_if "ln -T -- '$first' '$second' && rm -f -- '$first'"
fi

# e) remove up to 10 named files (never a folder, never a wildcard)
if ((${#paths[@]} >= 1 && ${#paths[@]} <= 10)); then
  expected='rm -f --'
  for path in "${paths[@]}"; do
    allowed_file "$path" || deny
    expected+=" '$path'"
  done
  run_if "$expected"
fi

deny
```

```bash
sudo chown root:root /usr/local/bin/aceva-backup-gate
sudo chmod 755 /usr/local/bin/aceva-backup-gate
grep -c $'\r' /usr/local/bin/aceva-backup-gate        # must print 0 (no Windows line ends)
bash -n /usr/local/bin/aceva-backup-gate               # must print nothing
```

Try the gate by hand, before SSH uses it:

```bash
sudo -u acevabackup env SSH_ORIGINAL_COMMAND='id' /usr/local/bin/aceva-backup-gate; echo $?      # refused, 126
sudo -u acevabackup env SSH_ORIGINAL_COMMAND= /usr/local/bin/aceva-backup-gate; echo $?          # refused, 126
sudo -u acevabackup env SSH_ORIGINAL_COMMAND="df -Pk -- '/srv/aceva-backups'" /usr/local/bin/aceva-backup-gate; echo $?   # the disk table, 0
```

### D. No scheduled jobs for this user

```bash
echo acevabackup | sudo tee -a /etc/cron.deny
ls /etc/cron.allow /etc/at.allow 2>/dev/null     # if one exists, it counts instead of the deny file: acevabackup must not be in it
command -v at && echo acevabackup | sudo tee -a /etc/at.deny
sudo crontab -l -u acevabackup                   # expected: no crontab for acevabackup
```

### E. The SSH block, for this user only

Add the block at the **very end** of `/etc/ssh/sshd_config`. A `Match` block lasts until the next `Match` or the end of the
file, so nothing that is meant for everybody may ever be added after it. Change nothing else in that file. Run the first
two commands one at a time:

```bash
sudo cp -a /etc/ssh/sshd_config /root/sshd_config.before-aceva-backup
sudo nano /etc/ssh/sshd_config
```

Go to the last line and paste:

```
# Aceva off-site backup. These lines apply to the user acevabackup ONLY. Keep this block at the END of this file.
Match User acevabackup
    AuthorizedKeysFile /etc/ssh/authorized_keys/%u
    AuthorizedKeysCommand none
    ForceCommand /usr/local/bin/aceva-backup-gate
    AuthenticationMethods publickey
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    PermitTTY no
    PermitUserRC no
    DisableForwarding yes
```

Save, then check the file:

```bash
sudo sshd -t        # must print NOTHING. If it prints anything, put the copy back (below) and do not reload
```

Check what SSH will do **before** you reload:

```bash
sudo sshd -T -C user=acevabackup,host=localhost,addr=127.0.0.1 | grep -iE '^(authorizedkeysfile|forcecommand|authenticationmethods|passwordauthentication|permittty|permituserrc|disableforwarding) '
for u in YOUR_ADMIN_USER root deploy; do
  echo "== $u"
  sudo sshd -T -C user=$u,host=localhost,addr=127.0.0.1 | sudo diff /root/aceva-sshd-before-$u.txt -
done
```

The first command must show the values of the block. The second must show **no differences** for anybody. Then reload
(not restart):

```bash
sudo systemctl reload ssh
```

**Keep the first session open. Open a SECOND SSH session from the PC as your admin user, and only when it logs in as
before may you close the first.** Check that whoever deploys the other websites over SSH can still log in. If anything is
wrong, in the session that is still open (or in the web console):

```bash
sudo cp -a /root/sshd_config.before-aceva-backup /etc/ssh/sshd_config && sudo sshd -t && sudo systemctl reload ssh
```

Do not use "SFTP only" (`ForceCommand internal-sftp`) instead of the gate: the server also needs `sha256sum`, `ln`, `rm`,
`mkdir` and `df`, and the gate allows exactly those commands.

## 5. Pin the server's host key (check it on the VPS console, not over the network)

The host key proves that the PC talks to **your** VPS and not to someone in between. You take its fingerprint from the VPS
itself, through the **provider's web console** (in the hosting control panel), not through a connection from the PC.

**VPS (web console):**

```bash
sudo ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

It prints something like `256 SHA256:AbCd...xyz root@vps (ED25519)`. Keep this window open.

**PC:** fetch the host key into a file used only for this (use exactly the same address you will put in the settings, and add
`-p <port>` after `-t ed25519` if your SSH port is not 22):

```powershell
ssh-keyscan -t ed25519 YOUR_SERVER | Out-File -Encoding ascii "$env:USERPROFILE\.ssh\aceva_backup_known_hosts"
ssh-keygen -lf "$env:USERPROFILE\.ssh\aceva_backup_known_hosts"
```

(Use `Out-File -Encoding ascii` as shown. A plain `>` in Windows PowerShell writes a format ssh cannot read.)

**Compare the two `SHA256:...` values character by character.**

* **They are the same:** done. The file now pins your VPS.
* **They differ:** STOP. Delete the file (`Remove-Item "$env:USERPROFILE\.ssh\aceva_backup_known_hosts"`) and do not
  continue until you know why. Never "fix" it by accepting whatever the network shows.

If `ssh-keyscan` prints nothing, you can write the line yourself: in the web console run `cat /etc/ssh/ssh_host_ed25519_key.pub`,
and in the file on the PC put one line: `YOUR_SERVER ssh-ed25519 AAAA...` (for a port other than 22:
`[YOUR_SERVER]:2222 ssh-ed25519 AAAA...`).

## 6. VPS: firewall and updates (change nothing here)

The VPS runs other live websites, so **this setup does not touch the firewall, the installed packages or the SSH settings of
others.** The backup needs only the SSH port you already log in through, and the programs checked in section 4 A come with
Ubuntu.

* Do **not** switch the firewall on (`ufw enable`), and do not add or remove firewall rules. Do not attach or change a rule
  set in the hosting control panel. On a server where the firewall is off, switching it on with the wrong rules takes every
  website offline.
* Do **not** run `apt upgrade`, and do not install or switch on automatic updates as part of this setup: both can replace or
  restart programs the other websites use.
* Do not change password logins or any other SSH setting outside the `Match User acevabackup` block.

Only look:

```bash
sudo ufw status verbose        # reads the rules; changes nothing
sudo ss -ltnp                  # which programs listen on which ports
```

One backup opens about 15 short SSH connections within a minute. If the rule for your SSH port says **LIMIT** (`ufw limit`
refuses more than 6 connections in 30 seconds), the copy will fail with "Could not connect". Do not change the rule as part
of this setup: plan it as separate server work, with whoever knows the other websites. (`fail2ban` is fine: it only reacts
to failed logins.) Keeping the server updated and its firewall right is also separate, planned work
(`docs/DEPLOY-VPS-KVM2.md`, sections 0.2 and 2).

## 7. Disk space

One backup is the database copy plus the copy of all uploaded files (the files are not compressed) plus a tiny manifest.
The VPS keeps what the PC keeps: every copy of the last 30 days and the first copy of each of the last 12 months, so **about 42
copies** (more if people press "Back up now").

> **Space needed = about 42 x (size of one backup) + at least 20% spare.**

Example: database copy 50 MB and files 1 GB give about 1.05 GB per backup, so about 44 GB, plus spare: **about 55 GB**.
Every file added to the system makes every later copy bigger, so look again every few months.

**On a shared server the disk is shared too:** if the backups fill it, the other websites (and Aceva, if it runs there) can
stop. Check the free space before you start. Nothing in this guide limits how much the backup user can write.

* Size of one backup today: Settings, Backups (the size in MB of each run), or look in the backup folder on the PC.
* Free and used space on the VPS: `df -h /srv` and `sudo du -sh /srv/aceva-backups`.

If the disk is full, the copy fails with "The second server's disk is full" or "could not be written", the CTO and the
Director are told, and the backup on the PC is not affected. Upload time matters too: 1 GB at 20 Mbit/s takes about 7 minutes.

## 8. PC: the settings

Add these lines to `backend\.env` on the PC (use forward slashes `/` in the paths; replace `<you>` with your Windows user name):

```
BACKUP_OFFSITE_SSH_HOST=YOUR_SERVER
BACKUP_OFFSITE_SSH_PORT=22
BACKUP_OFFSITE_SSH_USER=acevabackup
BACKUP_OFFSITE_SSH_PATH=/srv/aceva-backups
BACKUP_OFFSITE_SSH_KEY_FILE=C:/Users/<you>/.ssh/aceva_backup_ed25519
BACKUP_OFFSITE_SSH_KNOWN_HOSTS_FILE=C:/Users/<you>/.ssh/aceva_backup_known_hosts
```

`BACKUP_ENABLED=true` and the other backup lines must already be there. Optional: `BACKUP_OFFSITE_SSH_BIN` and
`BACKUP_OFFSITE_SCP_BIN` (full program paths). Without them the server uses Windows' own `C:\Windows\System32\OpenSSH\`
programs (Windows 11 has them; if not: Settings, System, Optional features, "OpenSSH Client").

All five of HOST, USER, PATH, KEY_FILE and KNOWN_HOSTS_FILE must be filled, or all left empty (the off-site copy is then off
and the server starts as before). A partly filled or wrong set stops the server at start-up with a message that names the
setting.

## 9. PC: run the check

The PC needs **OpenSSH 9.0 or newer** (`ssh -V` shows the version). From that version `scp` copies files over SFTP. An older
`scp` uses the old copy protocol, which the gate refuses (the check then fails at step 5, and nothing is harmed).

In PowerShell, from the project's `backend` folder:

```powershell
npx tsx scripts/backup-offsite-check.ts
```

It checks the settings, finds `ssh` and `scp`, logs in with the pinned host key, looks at the folder and its free space, sends a
tiny random test file the same way a backup is sent, compares its checksum on the VPS, and removes **only** that test file.
A good run ends like this (exit code 0):

```
  OK      1. settings: acevabackup@YOUR_SERVER, port 22, folder /srv/aceva-backups
  OK      2. programs: C:\Windows\System32\OpenSSH\ssh.exe and C:\Windows\System32\OpenSSH\scp.exe
  OK      3. logged in with the pinned host key; the backup folder exists and can be written
  OK      4. free space on the server's disk: 90.1 GB
  OK      5. a test file was sent, its SHA-256 matched on the server, and it got its final name
  OK      6. the test file was removed again (nothing else was touched)
```

A failed step says `FAILED`, why, and what to check. The command never prints a key or a host key fingerprint.

**Then prove that the key can do nothing else.** All three commands must be refused:

```powershell
$opts = @('-F','none','-i',"$env:USERPROFILE\.ssh\aceva_backup_ed25519",'-o','IdentitiesOnly=yes','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile=~/.ssh/aceva_backup_known_hosts','-p','22')
ssh @opts acevabackup@YOUR_SERVER id                               # aceva-backup-gate: refused
ssh @opts acevabackup@YOUR_SERVER                                  # no shell: aceva-backup-gate: refused
ssh @opts acevabackup@YOUR_SERVER "rm -f -- '/etc/hostname'"       # aceva-backup-gate: refused
```

If any of them is not refused, stop: delete the line in `/etc/ssh/authorized_keys/acevabackup` and check section 4 again.

Then **restart the Aceva server** (it reads `.env` only at start-up).

## 10. What you will see

* **Right after each backup** the copy is sent, in the background (a large one can take hours on a slow line; everything else
  keeps working, one copy at a time). If the server is stopped during a transfer, the next hourly try sends it again. Within the next hour the server also sends any successful backup of the last 7
  days (and always the newest one) that has no checked copy yet, so after this setup the recent copies arrive by themselves. The
  server must be running with its background work on (`OUTBOX_DISPATCH_INTERVAL_MS` above 0, the default). Older copies are
  not sent; if you want them on the VPS too, copy the folders by hand with `scp`.
* **Settings, Backups** shows one of:
  * **"Off-site: copied and verified \<time\>"**: the newest successful backup is on the VPS and every file was checked there.
  * **"Off-site copy failed: \<reason\>"**: the backup on the PC is safe; the server tries again every hour.
  * **"Not off-site yet"**: not sent yet (it is being sent, or the next try is due).
  * **"Not off-site: the copies are stored on this server"**: the off-site settings are not filled in.
* When a copy fails, the **CTO and the Director** get one bell notice and one email for that backup (not one every hour). Every
  attempt is kept in the database; the audit log shows the first failure of a backup, any new reason, and the success.
* The Home page and the daily summary rely on the same facts.

After a broken connection or a time limit, a half-sent file with `.partial-` in its name may stay on the VPS. It is never
used or restored. The name is the same on every try, so the next try writes over it instead of adding another, and when
that backup's copy is removed, its half-sent files go with it. A try that runs out of time does not stop the removal of old
copies. If some half-sent files stay anyway, list them with `sudo find /srv/aceva-backups -name '*.partial-*' -mtime +2`,
check the list, then remove those files.

The server removes a copy from the VPS only when the backup is marked as removed **and** its files on the PC are really
gone. If the database says "removed" while a file is still there (or cannot be looked at), the VPS copy is kept and the
server log says "its off-site copy is kept". Treat that line as a warning: find out why the two disagree.

## 11. Getting a backup back from the VPS (for a restore)

Use the PC (or any computer with this key, the known-hosts file and OpenSSH 9.0 or newer). The files stay encrypted while
you download them. The key cannot run commands, so you look at the folder with `sftp` and download with `scp`.

**Everything** (can be large):

```powershell
New-Item -ItemType Directory -Force D:\offsite-restore | Out-Null
scp -F none -i ~/.ssh/aceva_backup_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=~/.ssh/aceva_backup_known_hosts -P 22 -r acevabackup@YOUR_SERVER:/srv/aceva-backups D:\offsite-restore\
```

**Only one copy:** first see the newest manifests (the 8 characters before `.json` are the copy's reference). Start `sftp`,
type the two lines after the `sftp>` prompt, and read the list (`-t` puts the newest first):

```powershell
sftp -F none -i ~/.ssh/aceva_backup_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=~/.ssh/aceva_backup_known_hosts -P 22 acevabackup@YOUR_SERVER
```

```
sftp> ls -lt /srv/aceva-backups/manifest
sftp> bye
```

then download its three files into the same three folder names (put the reference in the first line):

```powershell
$ref = '1a2b3c4d'
foreach ($part in 'db', 'files', 'manifest') {
  New-Item -ItemType Directory -Force "D:\offsite-restore\aceva-backups\$part" | Out-Null
  scp -F none -i ~/.ssh/aceva_backup_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=~/.ssh/aceva_backup_known_hosts -P 22 "acevabackup@YOUR_SERVER:/srv/aceva-backups/$part/*-$ref.*" "D:\offsite-restore\aceva-backups\$part\"
}
```

Now follow `docs/RESTORE.md` exactly as for a local copy, with `--dir D:\offsite-restore\aceva-backups` (start with `list`,
then `verify`). You need the backup key (`BACKUP_ENCRYPTION_KEY`) and, after a restore, the data key: **neither is on the VPS**.
Keep their sealed copies away from both the PC and the VPS. If the PC is lost, you also need a new SSH key: add its public
key to `/etc/ssh/authorized_keys/acevabackup` through the web console (section 4 B), delete the lost PC's line, and do the
checks of section 12. The pinned host key was lost with the PC too: **pin it again on the new computer as in section 5**,
comparing it with the fingerprint in the web console, before you connect.

Practise this once (a restore from the VPS copy into a scratch database) before you rely on it.

## 12. Changing keys

**A new login key** (every year, or at once if the private key may have been copied):

1. PC: make a new pair with a new name, as in section 3 (for example `aceva_backup_ed25519_2027`).
2. VPS: add the new public key as a second line in `/etc/ssh/authorized_keys/acevabackup` (with `restrict`). If the old key
   may be stolen, **delete the old line now**, and do the checks below at once.
3. PC: change `BACKUP_OFFSITE_SSH_KEY_FILE`, run the check (section 9), restart the server.
4. VPS: delete the old line. PC: delete the old key files. Do the checks below.

**The checks (at every change of the key).** A new key helps only if nothing else lets the old holder back in:

```bash
sudo cat /etc/ssh/authorized_keys/acevabackup        # only your own lines, each starting with "restrict"
sudo find /home/acevabackup -name 'authorized_keys*' -o -name rc      # expected: nothing (this includes authorized_keys2)
sudo find /home/acevabackup ! -user root             # expected: nothing, the home belongs to root
sudo crontab -l -u acevabackup                       # expected: no crontab for acevabackup
sudo ls -l /var/spool/cron/crontabs/                 # no file named acevabackup
sudo ps -u acevabackup -o pid,lstart,cmd             # expected: no process. To end leftovers: sudo pkill -KILL -u acevabackup
ls -l /usr/local/bin/aceva-backup-gate /etc/ssh/authorized_keys/acevabackup    # both owned by root, writable by root only
sudo sshd -T -C user=acevabackup,host=localhost,addr=127.0.0.1 | grep -iE '^(authorizedkeysfile|forcecommand) '
sudo find / -xdev -user acevabackup -not -path '/srv/aceva-backups*' -not -path '/proc/*' 2>/dev/null | head -n 50   # files it made elsewhere
```

Anything that is not as expected means someone may have had more than this guide allows: treat the whole VPS, and
everything else on it, as possibly broken into. Also look through the backup folder for files that are not backup files.

**The VPS was reinstalled** (its host key changed): the copy stops with "host key does not match". Repeat section 5 from the
web console. Never just delete the known-hosts file and accept the new key from the network. The newly pinned key counts as
a new place: the screen no longer says "copied and verified", and within the hour the server checks the recent copies there
(the newest, and those of the last 7 days) and sends again whatever is missing. Older copies are not sent again. If the
disk was kept, copies sent before the change of key are **no longer removed automatically**: remove old ones by hand when
they are older than you keep copies.

**A new VPS:** set it up from section 1, change the settings, run the check. The server notices the new place and sends the
recent copies there again.

**The backup encryption key** is changed as `docs/RESTORE.md` section 7 describes. Old copies on the VPS still need the old key.

## 13. What this protects against, and what it does not

* **It protects against** losing the PC or its disk (fire, theft, failure), and a VPS break-in shows only encrypted files.
* **It does not protect against** someone who takes over the PC: the login key must be able to delete (to remove old copies), so
  they could delete the VPS copies too. If that matters, on the VPS keep an extra copy the backup user cannot touch, for
  example a weekly job of the root user that copies new files into a folder only root can read (`cp -an
  /srv/aceva-backups/. /root/aceva-archive/`; watch its disk space), or use your provider's VPS snapshots (restoring a
  snapshot of a shared server rolls back every website on it).
* **What a stolen backup key can still do**, with the gate in place:
  * download every copy on the VPS (the database and files copies are encrypted and useless without `BACKUP_ENCRYPTION_KEY`;
    the manifests are plain: sizes, checksums, a fingerprint of the key);
  * delete, overwrite or replace copies, add files of its own to the backup folder, and **fill the disk**, which on a shared
    server can stop the other websites;
  * over SFTP, which the gate does **not** limit to the backup folder: **read every file on the VPS that any user may read**,
    including such files of the other websites (their settings files with passwords should not be readable by everyone), and
    write wherever every user may write (such as `/tmp`).
* **What it cannot do**, as long as the VPS stays as section 4 leaves it: get a shell or run other programs, open a terminal
  or forward ports, add a key, a scheduled job or a start-up file, or change the gate or the SSH settings. A mistake in the
  setup, a later change of the SSH settings, or a fault in the SSH server itself would change that. A separate server (or a
  separate virtual machine) for the backups is safer than a shared one.
* Records must be kept for years (the plan asks for 10 years for finance records). The server keeps 12 monthly copies; keeping
  more is a decision for the owner.
