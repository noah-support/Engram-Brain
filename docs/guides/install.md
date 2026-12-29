# Install and manage Mineness

You need a Linux server or a Mac with Docker, git, 4 processor cores, 8 GB of memory and 10 GB of free disk space.

## Install

```sh
git clone https://github.com/noah-support/Mineness.git && cd Mineness && ENGRAM_URL=https://mineness.example.com ./mineness install
```

Use your own address. It must point to the server, and ports 80 and 443 must be open. Mineness arranges the certificate itself. Leave `ENGRAM_URL` out to try it on your own computer, at `http://localhost:8080`.

At the end you see a one-time code. Open the address in your browser and enter it. There you:

1. connect your company login (Google Workspace, Microsoft Entra ID or another login with OpenID Connect);
2. sign in, which makes you the super admin;
3. name another admin if you like, for when you are away;
4. make the first regions and name their owners.

> [!IMPORTANT]
> Copy the folder `data/secrets` to a safe place outside the server. Without `master_key` and `backup_key`, nobody can read the backups or the keys of connected apps.

### Behind a tunnel or another proxy

When something in front of Mineness already takes care of the certificate, add `ENGRAM_TUNNEL=1`:

```sh
ENGRAM_URL=https://mineness.example.com ENGRAM_TUNNEL=1 ./mineness install
```

Mineness then listens only on this computer, at `http://localhost:8080`. Point the tunnel there. `./mineness address https://...` changes the address later.

## Sign in without a company login, for testing

During the setup you can choose **None yet: email, password and a code**. Fill in who may sign in: whole addresses, or the email domain of your company.

> [!WARNING]
> This is for testing with invented data. Connect your company login before you use real data.

Codes go by mail if you fill in a mail server. Without one, you make a code on the server each time someone waits for one:

```sh
./mineness sign-in-code ann@example.com
```

| What | Command |
| --- | --- |
| Make three invented people, on an empty installation | `./mineness test-people` |
| Send invented messages, without connecting an app | `./mineness practice` |
| Ask each AI model a small question, and see why one refuses | `./mineness check-ai` |
| Delete everything and start empty | `./mineness wipe` |
| Connect or change the mail server, for codes and news | `./mineness mail smtp.example.com 587 mineness@example.com <user name> < password.txt` |
| Change who may sign in, or switch to the test sign-in | `./mineness test-login example.com guest@elsewhere.com` |
| Connect the company login, and delete all passwords | `./mineness login <address> <client ID> example.com < client-secret.txt` |

`test-login` signs everyone out. Delete `password.txt` and `client-secret.txt` afterwards.

## Company directory

Mineness blocks people who leave as soon as your directory says so. Choose one:

| Way | Command |
| --- | --- |
| Your directory calls Mineness (SCIM: Entra ID, Okta and others) | `./mineness directory scim`. The address is `https://your-address/scim/v2`, the key comes from `./mineness scim-key` |
| Mineness checks Google every five minutes | `./mineness directory google admin@example.com < service-account.json` |
| Mineness checks Microsoft every five minutes | `./mineness directory microsoft <tenant ID> <client ID> < client-secret.txt` |

Google needs a service account with domain-wide delegation for reading users, groups and group members. Microsoft needs an app registration with the application permissions `User.Read.All` and `GroupMember.Read.All`. Both can only read.

If a directory suddenly misses more than a fifth of all people, Mineness changes nothing and logs an error. That protects you from a half answer.

## Backups

Mineness keeps a continuous copy of the database, up to the last minute, plus one full copy a day. Fourteen days are kept. Once a month it restores the last backup next to the real database and compares both. The page `/status` shows whether the last backup is recent.

By default the backups are in `data/backup`, on the same server. **Put them on another machine**: set `ENGRAM_BACKUP` to a folder on a network disk when you install.

| What | Command |
| --- | --- |
| Make a backup now | `./mineness backup` |
| Prove that it can be restored | `./mineness check-backup` |
| Go back to the last backup | `./mineness restore` |
| Go back to a moment | `./mineness restore '2027-01-31 14:00:00+00'` |

The keys of connected apps are in `data/backup/keys`, still encrypted.

## Update

`./mineness update` makes a backup, checks it, and only then installs the new version. If the new version does not start, the old one comes back.

## When something is wrong

| Problem | Try |
| --- | --- |
| Is everything running? | `./mineness status` and the page `/status` |
| What went wrong? | `./mineness logs` |
| The super admin has left | `./mineness super-admin ann@example.com` |
| A backup or update says “Permission denied” about a key | Once: `docker exec engram-web-1 sh -c 'chmod 640 /var/lib/engram/keys/*'` |
| The one-time code has expired | `./mineness setup-code` |
| Nobody can sign in, because the company login changed | `./mineness login <address> <client ID> example.com < client-secret.txt` |

## Sign-in with SAML

This version supports OpenID Connect only. Google, Microsoft, Okta and Keycloak all offer it.
