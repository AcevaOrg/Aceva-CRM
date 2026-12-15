# Updates that go live by themselves

After a one-time setup, a push to `deploy/test-site` reaches https://flow.acevatech.com with nothing to paste, and the
site keeps answering while it updates.

## What happens after a push

1. GitHub merges the push with `main` and runs all checks on the merged code (about 20 minutes). `main` moves only when
   they pass. A failed check or a merge conflict shows as a red cross on GitHub, and nothing changes.
2. Within 3 minutes the server sees the new `main`, builds it in a folder of its own and switches to it. The old version
   serves visitors during the whole build.
3. `https://flow.acevatech.com/version.txt` shows the first 7 characters of the version that is live.

A pull request that somebody merges into `main` by hand goes live the same way, once its checks on `main` pass.
**Whatever reaches `main` goes live**, including other people's pull requests.

## Setup, once

1. Merge the pull request that adds these files into `main` (by hand this first time).
2. On the server, as root:

   ```bash
   curl -fsSL -o /root/aceva-install.sh https://raw.githubusercontent.com/AcevaOrg/Aceva-CRM/main/deploy/live/install.sh
   setsid -f bash /root/aceva-install.sh </dev/null >/root/aceva-install.log 2>&1
   tail -n +1 -f /root/aceva-install.log
   ```

3. Wait for `== DONE ==`. The site is away for some seconds, once, while its two ports are handed to systemd.

Do not paste the older update files after this: they build the old folder, which no longer serves the site.

## On the server

| Command | What it does |
| --- | --- |
| `aceva-deploy status` | The version that runs, and why a newer one is or is not live |
| `aceva-deploy rollback` | Goes back to the previous version and stays there until `main` changes |
| `aceva-deploy retry` | Tries a failed or rolled-back version again |
| `journalctl -u aceva-deploy -n 50` | The log of the last updates |
| `systemctl stop aceva-deploy.timer` | Pauses automatic updates (`start` resumes) |

The server cannot send mail, so a held or failed update shows only in `aceva-deploy status` and in `version.txt` not
changing.

## What still needs a person

- **Database changes.** The server never runs a migration. A version that needs one waits until the migration has been
  applied to the database, and then goes live by itself.
- **Changes to `.github/workflows/`.** GitHub does not let a workflow merge them: merge that pull request by hand.
- **Changes to `deploy/live/`.** The program that runs as root on the server is not updated by a push. Run the two setup
  commands again.

## How it works

- Each version has its folder in `/home/aceva/releases`; `current` names the one that runs. The running one and the one
  before it are kept.
- systemd holds ports 4000 and 3100 (`aceva-api.socket`, `aceva-web.socket`). While a service restarts, a visitor's
  request waits a few seconds instead of getting "502 Bad Gateway".
- The build runs at the lowest priority and may use only one of the server's two processors, so the sites stay quick
  while it works (the build takes longer for that). `BUILD_CPU_QUOTA=200%` in `/etc/aceva/deploy.conf` would give it both.
- A new version is used only if it builds, its website starts on a trial port, and after the switch both services
  answer. Otherwise the previous version comes back on its own.
- The script tested on a throw-away Ubuntu server: `deploy/live/rehearse.sh`, run by pushing the branch
  `deploy/rehearsal`.

Checked live on 15 December 2026: two versions (7c43487 at 12:48 AM and 32b2a88 at 8:24 PM, Pakistan time) went live by themselves; asking the site every few seconds during both switches, no request failed and the longest wait was 6.2 seconds.
