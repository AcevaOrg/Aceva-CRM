# Restoring a backup (Module 12)

This page is for the person who has to get the data back: the Director, the CTO or whoever they ask. It needs a command window
(PowerShell on Windows) and about an hour the first time. Read "What you need first" before anything else. Nothing here changes the
live system unless you use `--i-know`.

## 1. What a backup is

Every night at 02:00 (Pakistan time) the server makes one backup. A backup is three files in the backup folder:

| Folder | What it holds | Encrypted |
|---|---|---|
| `db/` | a full copy of the database (made with `pg_dump`) | yes |
| `files/` | every uploaded file (documents, photos, payslips) with a SHA-256 for each | yes |
| `manifest/` | a short text file: what the backup holds, the checksums, the fingerprint of the key, the audit log "anchor" | no (it holds no secret) |

Encryption is AES-256-GCM. A changed, cut-off or swapped file is found, not silently restored. The server keeps 30 daily copies and
12 monthly copies (the first good backup of each month is the monthly one) and removes only files it made itself.

The Redis data (logins) is not backed up on purpose: everybody logs in again after a restore. The server's settings file (`.env`, with the
keys and passwords) is NOT part of the backup either: keep your own safe copy (see 2).

## 2. What you need first

1. **The backup folder.** It is the folder named in `BACKUP_LOCAL_DIR` on the server (on the development computer: `D:\aceva-backups`; never drive C:).
   The Backups screen shows the folder after "Stored in". Copy the whole folder, or only the copy you want (its three files), to the computer
   where you restore.
2. **The backup key** (`BACKUP_ENCRYPTION_KEY`, 32 random bytes written as base64). Without it a backup cannot be opened by anyone, including us.
   The Owner keeps a sealed offline copy; the server holds the working copy in its settings file. The application never shows it and the
   script never prints it.
3. **The data key** (`DATA_ENCRYPTION_KEY`). The database copy holds the two-step login secrets, ID card numbers and bank numbers encrypted with
   this second key. After a restore the application needs it again, or those fields cannot be read. Keep it with the backup key (separately from the backup folder).
4. **PostgreSQL 17 programs** (`pg_restore`, and `createdb` if you want the script to create the scratch database). On Windows they are in
   `C:\Program Files\PostgreSQL\17\bin` (on the development computer `D:\PostgreSQL\17\bin`).
5. **The code**: this repository, with `npm install` done (use `backend`).

Check the Backups screen first. It shows when the last good backup was made, how many copies exist, and whether the last restore test passed.
The server reports the copies as "not off-site" until an off-site copy exists (see 8).

## 3. Check a copy (safe, writes nothing)

Open a **new** PowerShell window in the `backend` folder.

**Never type or paste a key or a password into a command.** Windows PowerShell saves every command line you type, in plain text, in
your profile (`%APPDATA%\Microsoft\Windows\PowerShell\PSReadLine\ConsoleHost_history.txt`), and it stays there after the window is
closed. Switch the saving off in this window first, and let PowerShell **ask** for each secret, as below: what you answer to such a
question is hidden and is not part of any command. (If a key or password was ever typed into a command, open that file and delete
the line.)

```powershell
# 0. first: nothing typed in THIS window is saved to the history file
Set-PSReadLineOption -HistorySaveStyle SaveNothing

# the key goes in this window only. PowerShell asks for it and hides it (paste with a right-click, then press Enter)
$secure = Read-Host 'Backup key' -AsSecureString
$env:BACKUP_ENCRYPTION_KEY = [System.Net.NetworkCredential]::new('', $secure).Password.Trim()
$env:BACKUP_PG_RESTORE_PATH = 'D:\PostgreSQL\17\bin'      # your PostgreSQL bin folder

# 1. which copies are in the folder (newest first; needs no key)
npx tsx scripts/backup-restore.ts list --dir D:\aceva-backups

# 2. is the newest copy good? (or add --run <reference> from the list)
npx tsx scripts/backup-restore.ts verify --dir D:\aceva-backups
```

`verify` prints one line per check and ends with "The copy is good" (exit code 0). It checks:
the manifest, the checksum of the database copy, that every encrypted chunk decrypts (so nothing was changed or cut off), that `pg_restore` can read the
table list and the core tables are there, and that every uploaded file is in the files copy with the right SHA-256. If a line says FAILED, or it ends
with "did NOT pass", use another copy and tell the CTO. If it says "made with another key", you need the older key named there (see 7).

## 4. Restore into a scratch database (always do this first)

A scratch database is a new, empty database with "restore", "scratch" or "test" in its name. The script refuses the live database (the one in
`DATABASE_URL`) unless you add `--i-know`.

**Restore with the application's own database role** (`aceva_app`), not with the administrator. The restore does not copy ownership, so
whoever restores owns the tables, and the application must own them to use them. The administrator only creates the empty database and
makes `aceva_app` its owner (on a new server, first the role itself).

**The port.** The commands assume PostgreSQL's usual port 5432. If your server listens on another port, add `-p <port>` to every
`createuser`, `createdb` and `psql` command and put the port in `DATABASE_URL` (the script takes it from there, or from `--port`).
Without `-p` those programs go to whatever server answers on 5432.

### On a brand-new database server

A new PostgreSQL server holds nothing of ours. A restore needs this, and nothing more, in the database server:

* **PostgreSQL 17**, the version the copies are made with (the manifest shows it as `pgDumpVersion`; tried with 17.12).
* **The role `aceva_app`.** The copy holds no roles and no passwords. Make it once, as the administrator, **before** you set
  `PGPASSWORD`. The program asks for the new role's password twice and hides it (use the password the server's settings file has in
  `DATABASE_URL`, or put the new one there). The role gets no right to create databases or roles. No other role is needed: the copy
  holds no owners and no permissions.

  ```powershell
  & 'D:\PostgreSQL\17\bin\createuser.exe' -h 127.0.0.1 -U postgres --pwprompt aceva_app
  ```

* **A UTF8 database.** Always create it with `-E UTF8 -T template0`, as below. Do not rely on the server's default: a PostgreSQL set
  up on Windows without naming an encoding makes **WIN1252** databases, and a copy that holds text in another script (Urdu, for
  example) cannot be restored into one (`character with byte sequence ... has no equivalent in encoding "WIN1252"`). The script
  refuses a database that is not UTF8.
* **The locale (sorting rules)** is not in the copy: the new database takes the server's. The stored text is the same; the order in
  which names sort can differ. On Windows the server's usual locale works with UTF8 (a restore into the `C` locale was tried too).
  If `createdb` says the encoding does not match the locale (not tried here; it concerns Linux), add `--locale=C.UTF-8` or another
  UTF-8 locale of that server.
* **No extensions to install.** The database uses only `plpgsql`, which every PostgreSQL has.

Outside the database server the application also needs the code (the same version as the copy or newer; if newer, apply the newer
migrations before you start it, see `docs/SETUP.md`), Redis, the settings file with the same two keys (see 2) and the uploaded files
(below).

```powershell
# 1. once, by a database administrator: an empty UTF8 scratch database that belongs to the application role.
#    Do this BEFORE setting PGPASSWORD, so the program asks for the administrator's password.
& 'D:\PostgreSQL\17\bin\createdb.exe' -h 127.0.0.1 -U postgres -O aceva_app -E UTF8 -T template0 aceva_restore_test

# 2. then restore as the application role, in the window of section 3 (its history saving is off). PowerShell asks for the
#    password and hides it: never write the password into a command or into DATABASE_URL
$secure = Read-Host 'Password of aceva_app' -AsSecureString
$env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $secure).Password
$env:DATABASE_URL = 'postgresql://aceva_app@127.0.0.1:5432/<live database name>'   # only so the script knows the server, the user and the live name
npx tsx scripts/backup-restore.ts restore --dir D:\aceva-backups --database aceva_restore_test
```

If the application role may create databases, `--create` makes the database for you (as UTF8). The script checks the copy again, refuses a database that is
not UTF8, restores through a pipe (the decrypted dump is never written to the disk) and prints the employee count and the number of audit rows it found.

The whole restore is **one transaction**: it either finishes completely or changes nothing. If it stops with an error, the database is as it was
before; read the lines under the error, fix the cause and run it again.

**Files.** To get the uploaded files back, write them to an empty folder, check them, then copy **what is inside** its `files` folder into the
server's `FILE_STORAGE_ROOT` (so that `files\employees\...` becomes `<FILE_STORAGE_ROOT>\employees\...`):

```powershell
npx tsx scripts/backup-restore.ts extract --dir D:\aceva-backups --out D:\restore-check
```

This writes `aceva.pgdump` (the decrypted database copy) and the `files` folder. **Both are unencrypted**: protect the folder and delete it when you are finished.
**Before you extract, make sure you may delete in the place you choose.** On drive D: of the development computer, new folders let you create files but
not delete them (only an administrator can), see `docs/SETUP.md`, "Module 12 setup", section 3.
The script refuses an output folder on drive C: (add `--allow-system-drive` only if you are sure) and a folder that is not empty.

**Is the restored copy right?** Start the application on a **test server** with `DATABASE_URL` pointing at the scratch database and the
same `DATA_ENCRYPTION_KEY`, log in and open the main screens.

> **Before you start a test server on a copy of real data**, so that it cannot send anything to real people or write backups: set
> `OUTBOX_DISPATCH_INTERVAL_MS=0` (no reminders, older mailers, daily summary or scheduled jobs) **and**
> `BACKGROUND_WORKERS=off` (otherwise the notification and client emails still queued in the copy are sent),
> `BACKUP_ENABLED=false`, point `SMTP_HOST` at Mailpit (or no real mail server), and give it its own Redis or its own
> `REDIS_KEY_PREFIX`.

Then check the audit log against the outside copy of its newest fingerprint. The copy's manifest (a text file under `manifest/`)
holds, under `audit`, a row number (`headSeq`) and a hash (`headHash`). The restored database must hold exactly that hash at that
number (this only reads):

```powershell
& 'D:\PostgreSQL\17\bin\psql.exe' -h 127.0.0.1 -U aceva_app -d aceva_restore_test -c "SELECT seq, hash FROM audit_chain WHERE seq = <headSeq>;"
```

A log that was rewritten before the backup was made would not match. The Audit log screen on the test server shows the checks
that were copied with the data, **not a new check of the restored copy**: with background work off no new check runs.

**When you are finished** (also after section 5), take the secrets out of the window and close it:

```powershell
Remove-Item Env:BACKUP_ENCRYPTION_KEY, Env:PGPASSWORD -ErrorAction SilentlyContinue
Remove-Variable secure -ErrorAction SilentlyContinue
exit
```

## 5. A real recovery (the live database is lost)

1. Stop the application. Do not delete anything yet.
2. Pick the newest copy that passes `verify`.
3. The safest way: keep the broken database (rename it) and create a new empty one for the live system, owned by `aceva_app`
   and in UTF8 (`createdb -O aceva_app -E UTF8 -T template0`, as in 4; on a new server first the role, see "On a brand-new database
   server" in 4). Ask the CTO.
4. Restore with the live database name and `--i-know` (in a window set up as in sections 3 and 4: history saving off, the key and
   the password given when PowerShell asks):

```powershell
npx tsx scripts/backup-restore.ts restore --dir D:\aceva-backups --database <live database name> --i-know
```

   If that database still has tables, `--i-know` **replaces them**: the old objects are dropped and the copy is put in their place, in the same single
   transaction. If something in the database is not in the copy but depends on it (for example a view someone added by hand, or tables from a newer
   version of the program), the restore stops and nothing is changed: use a new empty database instead.

5. Extract the files and put them into `FILE_STORAGE_ROOT` (see 4).
6. Put back the server's settings file with the same two keys, start the application, check the audit log against the outside copy with the
   query in 4, then tell everybody to log in again. On the audit integrity screen, look at WHEN its result was made: one from before the
   restore was copied with the data. There is no button to run a new check; the nightly one runs at 01:45.
7. Make a manual backup straight away (Backups screen, "Back up now"; Director or CTO) and record what happened.

Anything entered after the copy was made is lost. The copy is as old as its date in the manifest.

**One thing you will see after any restore.** The database copy is taken while its own backup run is still "running", so in the
restored database that run is not recorded as finished. While less than 2 hours have passed since it started, the screen shows
a backup running and "Back up now" answers "A backup is already running". After 2 hours it no longer counts, and the next backup
marks it failed with "The run did not finish". This is expected; the copy you restored from is still good. (A backup that
was started by hand may also leave its job waiting in the restored database. If that job runs again, it never replaces a
file that is already in the backup folder. Check the Backups screen after the first start.)

**The audit check after a real recovery.** Every night the server compares the audit log with the newest successful backup and with
every manifest in the backup folder (the outside copies of its newest row). The copies made AFTER the one you restored describe audit
rows the restored database no longer has, so the check reports "the audit log failed its check" (cut short, or different from the
outside copy). That is true: those rows are gone. After you have recorded the recovery, move the `manifest/` files that are newer
than the restored copy out of the backup folder into a safe archive (do not delete them: they are the record of what was lost). The
next check is then clean. Moving them needs access to the server's files (and the right to delete in that folder), which somebody
who can only change the database does not have. There is no button that "accepts" a break. Until the files are moved, the check stays broken (it goes on past the break, so
any other change is still found and reported). The alert comes again whenever the first broken row, the newest one or the number
of broken places changes, which happens while new rows are added past the old copies' row numbers and when old copies are removed,
so the Owner, Director and CTO may get it more than once. Keep the Owner's daily summary emails from before the recovery (they
print the newest fingerprint) with the record of the recovery.

## 6. The monthly restore test and who records it

* **Automatic check** (by the server, 03:00 on the 2nd of every month; the Director or CTO can start it at once with **Check the
  newest copy now** on Settings, Backups): it opens the newest copy and does everything in section 3. It does **not** restore into a
  database (an automatic restore into a scratch database is not built; the setting `BACKUP_RESTORE_TEST_DATABASE_URL` is not used
  yet). The result appears under "Restore tests" as an "Automatic check" by "System". A failed one sends a "A restore test failed"
  notice (bell and email) to the CTO and the Director.
* **Manual restore test** (by a person): once a month the **Director or the CTO** restores the newest copy into a scratch database on
  a test server with the steps above, then records it on Settings, Backups, **Record a restore test**: Passed or Needs attention,
  how long it took in minutes, and what was checked (3 to 500 characters, for example "restored to the test server; employees and
  audit rows counted; the audit fingerprint at row N matched"). The record is made for the newest good copy, with your Emp-ID and
  the time, is audited, and can never be edited or deleted. The Owner sees it but cannot make one.

A backup that has never been restored is only a hope: the automatic check does not replace the manual test. Put the monthly date
in the Director's or CTO's calendar; the program does not remind anyone to do the manual one.

## 7. Key notes

* **Lost key = lost backups.** Keep the sealed copy of the backup key where the Owner decided, and a second sealed copy in another place. Never in the repository,
  an email or a chat. The Backups screen and the API never show the key.
* **Rotating the key.** Put a new `BACKUP_ENCRYPTION_KEY` and a new label in `BACKUP_ENCRYPTION_KEY_ID` (for example `b2`) in the settings file and restart. New backups use the new key.
  Old copies are NOT re-encrypted: keep every old key until the last copy made with it has been removed (up to 12 months). Each manifest names the key by a fingerprint (and
  the label) so you can tell which key opens which copy; the script says so when you give the wrong one. Make a manual backup and a restore check right after a rotation.
* The backup key must differ from the data key (the server refuses to start with backups on otherwise).

## 8. The off-site copy (the second server)

The backup folder is on the same server (or the same site) as the database. A fire, a theft or a failed disk takes both. The
Owner decided that a second copy of every backup goes to **the Owner's own KVM2 VPS** over SSH. Setting it up (the user, the
folder, the key, the pinned host key, the settings, the check command) is in **`docs/VPS-BACKUP-SETUP.md`**. Until it is set up,
the server reports "not off-site", and that is true. Meanwhile copy the backup folder to another place at least weekly (an
external disk kept somewhere else); the files are encrypted, so a lost disk does not leak data, but keep the key separate.

* The Backups screen says **"Off-site: copied and verified"** only when the newest successful backup is on the second server
  and every file there had the same SHA-256 as the local one. Otherwise it says "Off-site copy failed: ..." or "Not off-site yet".
* The second server keeps the same copies as the backup folder, in the same three folders (`db/`, `files/`, `manifest/`).
* **To restore from it**, download the folder (or the three files of one copy) with `scp` as `docs/VPS-BACKUP-SETUP.md`,
  section 11 shows, then follow sections 2 to 5 above with `--dir` set to the downloaded folder (`list`, then `verify`, first).
  The second server holds neither the backup key nor the data key: you need your sealed copies.
* If the **application is ever hosted on that same VPS**, the copy there is no longer off-site: set up a second place.
* Still the Owner's decision: how long records must be kept. The server keeps 12 monthly copies; a longer archive (the plan
  wants finance records for at least 10 years) is a deployment decision.

## 9. If something goes wrong

| What you see | What it means / what to do |
|---|---|
| `The key is missing` | Set `BACKUP_ENCRYPTION_KEY` in this window the way section 3 shows (`Read-Host`, never typed into a command). |
| `made with another key` | The copy is older than a key rotation. Use the key whose label the message shows. |
| `FAILED the database copy has the checksum recorded for it` | The file changed or was damaged after the backup. Use another copy. |
| `pg_restore was not found` | Give `--pg-bin <PostgreSQL bin folder>` or set `BACKUP_PG_RESTORE_PATH`. |
| `is the CONFIGURED database` | You named the live database. Use a scratch name, or `--i-know` for a real recovery. |
| `The database ... already has N tables` | Restore into an empty database, or add `--i-know` to replace what is in it. |
| `role "aceva_app" does not exist` | A new database server: make the role first (see 4, "On a brand-new database server"). |
| `uses the encoding ..., but the application needs UTF8`, or `has no equivalent in encoding` | The database was not made as UTF8. Make a new one with `-E UTF8 -T template0` (see 4). |
| `NOTHING in the database ... was changed` | `pg_restore` could not finish; the lines under the message say why. The database is as before. A new empty database owned by `aceva_app` avoids most causes. |
| `permission denied` when the application starts on a restored database | It was restored by another database role. Restore again, into a new database, as `aceva_app` (see 4). |
| The Backups screen shows the last backup as failed | Ask the CTO: the reason is in the server log and on the run's row (neither ever contains a key or a password). A failed nightly backup is not retried the same day: press "Back up now" once the cause is fixed. |
| "Backups are not set up on this server" | `BACKUP_ENABLED` is not `true`, the key is missing or not 32 bytes of base64, or `BACKUP_LOCAL_DIR` is on drive C: or is the top of a drive. |
| "A backup is already running" right after a restore | See the note at the end of section 5: wait until 2 hours have passed since the restored copy started. |
| Files with `.partial-` in their name in the backup folder | Half-written files left by a server that stopped mid-backup. Or, where the server may not delete files in that folder, a second name of a finished copy (the same file, not extra space; give the server's user the delete right, see `docs/SETUP.md`, "Module 12 setup", section 3). They are never listed or restored. They are not cleaned up automatically yet. |

**Trust in the folder.** The script reads the copy's own manifest, not the server's records, so somebody who can write to the backup
folder could put an older, genuine copy in its place. Look at the copy's date before you rely on it; the audit fingerprint check in
section 4 and the server's nightly check also show it.
