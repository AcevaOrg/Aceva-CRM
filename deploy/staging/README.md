# Test site install kit

For `https://flow.acevatech.com` on a server prepared with `docs/DEPLOY-VPS-KVM2.md` (sections 4 to 6 and 11:
accounts, Node 24 in `/opt/aceva-node24`, Redis with its password in `/root/aceva-redis-password`, ClamAV on
`127.0.0.1:3310`, the Nginx site and its certificate). The test site uses a database that already has all migrations.

1. Add the server's deploy key to GitHub (read only) and clone this branch to `/home/aceva/Aceva-CRM` as `aceva`.
2. On the server, as `root`: `bash /home/aceva/Aceva-CRM/deploy/staging/install.sh <your public IPv4>`
3. When it asks for two values, run `node deploy/staging/copy-secrets.mjs` on the PC that has `backend/.env`. It puts
   each value on the clipboard without showing it. Never send these values in a chat or an e-mail.

The script runs no migration and changes no other website. It can be run again after an error. If it stops, send the
last lines it printed.

When your internet address changes, the site answers `403`. Run step 2 again with the new address.

| File | What it is |
|---|---|
| `install.sh` | The whole install on the server |
| `write-env.mjs` | Writes `/etc/aceva/api.env` from the two pasted values and new server-only values |
| `check-db.mjs` | Read-only check that the database has every migration of this code |
| `copy-secrets.mjs` | PC only: copies the two values without showing them |
| `aceva-api.service`, `aceva-web.service` | systemd services (API on 4000, website on 127.0.0.1:3100) |
| `supabase-ca.crt` | Supabase's public root certificate (no secret) |
