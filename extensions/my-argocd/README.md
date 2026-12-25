# 🐙 My Argo CD

Search applications across several Argo CD servers, then open, inspect or sync the one you found.
Each server has its own sign-in, and can be reached directly or through a Kubernetes port forward.

This is a fork of [ArgoCD for Raycast](https://github.com/PixiBixi/raycast-argocd) by
[PixiBixi](https://github.com/PixiBixi), which is on the
[Raycast Store](https://www.raycast.com/pixibixi/argocd). What this one changes:

- Servers inside a cluster, reached through a `kubectl port-forward` that the extension runs itself.
- An application opens as a live summary of its resources, with logs, events, manifests, restart, rollback and most
  of what else the web UI does.
- Sync and every other change are available on production servers too, still behind a confirmation.
- Several servers can be added at once from a link.
- Signing in does not end the `argocd` CLI's own session, and the mode that borrowed that session is gone.

The links to `openwiki` below are the original's documentation. They explain the design well, but
don't cover these changes.

## 🔍 Commands

| Command                | Mode             | What it does                                                              |
| ---------------------- | ---------------- | ------------------------------------------------------------------------- |
| Search Applications    | view             | Every instance at once, or one. Paints from cache, refreshes behind you.  |
| Search ApplicationSets | view             | ApplicationSets with a rollup of what each generated, and a jump to them. |
| Manage Instances       | view             | Add and edit instances, see reachability, handle logins and tokens.       |
| Monitor                | menu bar, 10 min | Counts what is degraded or out of sync. Also keeps the cache warm.        |

## 🚀 Install

Raycast on macOS, and Node 22.22.2 or later. Port forwards also need `kubectl`, and a login for the cluster.

```sh
npm ci
npm run dev
```

The commands stay in Raycast after you stop `npm run dev`. It can be installed alongside the Store's
extension.

## ⚙️ Adding an instance

**Manage Instances** → add → fill in:

| Field               | Notes                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------- |
| Name                | How it is labelled in results, for example `prod-tooling`.                              |
| Connection          | Direct, or a Kubernetes port forward. See below.                                        |
| Server URL          | For a direct connection. The base URL of the Argo CD web UI, `https` only.              |
| Environment         | `prod`, `preprod`, `canary` or `dev`. Sets the badge colour and the sync warning.       |
| Authentication      | See below.                                                                              |
| Allow sync          | On by default. Off hides everything that makes a change, and the client refuses it too. |
| Include in searches | Off keeps it configured without querying it.                                            |

Stored in Raycast's local storage. No hostname is committed here.

## 🔌 Kubernetes port forward

For an Argo CD that is only reachable inside its cluster, set **Connection** to "Kubernetes Port
Forward" and enter its service, namespace and port. The usual ones, `argocd-server` in `argocd` on
port 80 over HTTP, are filled in. HTTP is right when Argo CD runs with `server.insecure`. HTTPS only
works with a certificate this Mac trusts for `127.0.0.1`.

The extension runs `kubectl port-forward` when it needs the server, on a free local port, listening
on this Mac only. It reuses that forward until it has gone unused for 30 minutes, and replaces it if
it stops working. **Disconnect Port Forward** in Manage Instances stops it straight away.

- With **Monitor** on, the servers are checked every 10 minutes, so their forwards stay open.
- Opening a web page through a forward keeps it open for 8 hours, because the extension can't see
  whether the page is still in use.
- Name the context if a kubeconfig holds several clusters. Otherwise the instance follows whatever
  its current context is.

### Add several at once

Open a link of this form to add or update instances, matched by name. Raycast shows what it will do
and asks first. The link can't carry a credential.

```
raycast://extensions/pixibixi/my-argocd/manage-instances?context=<URL-encoded JSON>
```

```json
{
  "importInstances": [
    {
      "name": "Dev",
      "env": "dev",
      "portForward": {
        "kubeconfig": "~/.kube/dev",
        "context": "dev",
        "namespace": "argocd",
        "service": "argocd-server",
        "port": 80,
        "protocol": "http"
      }
    }
  ]
}
```

## ⚡ A hotkey for each instance

**Argo CD: Dev**, **Prod**, **Canary** and **Preprod** each search only the instances marked with that
environment. In Raycast's settings, find them under this extension and give them a hotkey or an alias.
Preprod is off until you turn it on there.

For two instances in the same environment, choose **Create Quicklink for Instance** in **Manage
Instances**, and give the quicklink a hotkey under Quicklinks. Raycast only lets a quicklink use its own
built-in icons, so it won't have the Argo CD one.

## 🔐 Authentication

| Mode              | Identity                           | Setup                                 |
| ----------------- | ---------------------------------- | ------------------------------------- |
| 🥇 Single sign-on | **Yours**                          | A browser login, from the extension   |
| ⚠️ API token      | The token's account, **not yours** | **Set API Token** in Manage Instances |

### Single sign-on with the bundled Dex

Nothing to set up: Argo CD already registers the client that this uses. A sign-in lasts as long as
Argo CD's token, 24 hours by default. After that, opening Search Applications starts the next one.

**Renew in the background** avoids the daily sign-in, at a cost. Dex keeps one renewable session per
person and shares it with the `argocd` CLI, so signing in here ends the CLI's session, and signing in
with the CLI ends this one.

**Dex Connector** goes straight to one sign-in method, `github` for example, when a server offers
several.

### Signing in through a port forward

Your identity provider always sends the browser back to the `url` in the server's `argocd-cm`,
however you reached the server. The extension reads that address and does one of three things:

| The server's `url`                               | What happens                                                                                                                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A public address that answers                    | The browser signs in there. Everything else goes through the forward.                                                                                                               |
| An address on this Mac, `http://localhost:18080` | The forward uses that port, so the sign-in comes back through it. The provider must allow `http://localhost:18080/api/dex/callback`.                                                |
| An address that doesn't answer                   | The sign-in ends on a page that can't load. The extension opens its own page first, which asks you to paste that page's address, and finishes the sign-in through the port forward. |

The second is the one to choose for a server that is not public. With several, give each its own port
and alternate `localhost` and `127.0.0.1`, because the web UI's cookie is shared between ports.

### Single sign-on with another provider

It needs a **public** OIDC client, because Argo CD's web client is confidential and a token exchange
on it without a secret is refused. Once, with whoever administers your identity provider:

1. Create a public OIDC client: no secret, PKCE required, token endpoint auth method `none`,
   grants `authorization_code` and `refresh_token`, redirect URI
   `http://localhost:8085/auth/callback`, assigned to the same group as the Argo CD app.
2. Set `oidc.cliClientID: <the new client id>` in `argocd-cm`, on each instance.

That URI is the one the official CLI uses on its default port, so registering it also makes
`argocd login --sso` work for everyone. These sessions renew themselves.

### ⚠️ API token, only where single sign-on cannot run

An ArgoCD account token carries **the account's permissions, not yours**. That means your
requests stop being attributable in the audit log, and the token can grant more access than
your own account has. It is a personal workaround, not a way to onboard a team, and creating one
needs `accounts, update`, which usually means an administrator.

If you still need it:

```sh
argocd account generate-token --account <account-with-apiKey> --server argocd.example.com --grpc-web
```

Without `--expires-in` it never expires. That command needs a session itself, so bootstrap it
from the web UI: copy the `argocd.token` cookie and pass it as `--auth-token`. ⚠️ Generating a
token **writes** to `argocd-secret`, so do not run it against an instance you may only read.

Give each machine its own token id, `raycast-<hostname>` rather than `raycast`: a token's value
cannot be read back, so replacing one invalidates it, and a shared id means configuring a second
machine silently breaks the first.

Set the instance's mode to `API token`, then **Set API token**. It goes into Raycast's own
encrypted storage, which only this extension can read, and the write is verified by reading it
back before success is reported. **Clear API token** removes it.

## 🎛️ Preferences

| Preference                 | Default | Range       |
| -------------------------- | ------- | ----------- |
| Cache TTL                  | `60`    | 5 to 3600 s |
| Request Timeout            | `15`    | 3 to 120 s  |
| Reachability Probe Timeout | `4`     | 1 to 30 s   |
| Max Results                | `60`    | 10 to 200   |

A value that does not parse falls back to the default; out of range is clamped.

`Monitor` adds **When everything is healthy**, off by default, so the menu bar stays
quiet until something needs attention.

## 🔎 Finding an application

Type part of its name, project, namespace or ApplicationSet. The line above the list says how many there
are and what is wrong with them.

The **Filter** menu next to the search box (`⌘P`) narrows the list by sync, health, last deployment,
namespace or project, and shows how many each would leave. `⌘F` offers the same choices and combines them,
such as "Out of sync" in one namespace. `⌘⇧F` clears them. In Search Applications the menu also picks the
instance.

The same filters work as words in the search box:

| Word                                   | Keeps                                             |
| -------------------------------------- | ------------------------------------------------- |
| `is:attention`                         | Anything degraded, missing or out of sync         |
| `is:outofsync`, `is:synced`            | By sync status                                    |
| `is:degraded`, `is:progressing`, …     | By health: also `healthy`, `missing`, `suspended` |
| `is:syncing`, `is:failed`              | A sync is running, or the last one failed         |
| `is:auto`, `is:manual`                 | Whether auto-sync is on                           |
| `project:`, `ns:`, `cluster:`, `repo:` | Anything containing the text after it             |

So `is:degraded project:web api` finds the degraded applications of the web project that match "api".
`⌘.` pins an application to the top of the list.

**Sync or Refresh Several** (`⌘⇧B`) starts with the applications the list is showing, with the ones out of
sync already chosen.

## 🌳 Inside an application

`↵` shows one line for each thing in the application. A Deployment's line has when it was last
updated and how many of its pods are ready. Anything with a problem moves to the top, with the reason. It updates by
itself, every 3 seconds during a rollout and every 15 otherwise.

`↵` on a Deployment, CronJob or anything else that runs pods opens its own screen: the pods, then what there
is to look at (logs, events, details, diff) and to do (restart, scale and whatever else the server offers).

Searching finds pods too. ReplicaSets, and what Kubernetes keeps for itself, only appear when you pick their
kind from the menu.

On a resource:

| Action                 | Shortcut | Notes                                                                                    |
| ---------------------- | -------- | ---------------------------------------------------------------------------------------- |
| Show details           | `↵`      | Containers and why they stopped, recent events, and the live manifest.                   |
| Show logs              | `⌘L`     | See below.                                                                               |
| Show diff              | `⌘D`     | For a resource that is in git.                                                           |
| Show events            | `⌘E`     |                                                                                          |
| Show manifest from git |          | What git asks for, rendered.                                                             |
| Restart                | `⌘⌥R`    | 🔒 Deployments, StatefulSets, DaemonSets and Rollouts.                                   |
| More actions           | `⌘⇧A`    | 🔒 Whatever the server offers for that kind: scale, pause, promote, or its own.          |
| Sync only this         |          | 🔒 Hooks don't run for a partial sync, and it isn't in the history.                      |
| Delete                 | `⌃D`     | 🔒 Normally, at once, or keeping what it created.                                        |
| Open and copy          |          | Its public address, its page in Argo CD, and `kubectl` commands, a pod's shell included. |

On the application, from the list, its own row or the overview:

| Action                      | Shortcut     | Notes                                                                          |
| --------------------------- | ------------ | ------------------------------------------------------------------------------ |
| Sync                        | `⌘S`         | 🔒 With the application's own options.                                         |
| Sync with options           | `⌘⇧S`        | 🔒 See below.                                                                  |
| Stop the running sync       |              | 🔒 While there is one.                                                         |
| Auto-sync                   |              | 🔒 On or off, pruning and self-heal.                                           |
| Show overview               | `⌘I`         | Conditions, the deployed commit, sync policy, source and destination.          |
| Show application diff       | `⌘⇧D`        | Everything out of sync.                                                        |
| Show history and roll back  | `⌘⇧H`        | 🔒 Argo CD can't roll back while auto-sync is on, so that is turned off first. |
| Show last sync              | `⌘Y`         | Follows a running one until it finishes.                                       |
| Show application events     | `⌘⇧E`        |                                                                                |
| Refresh, hard refresh       | `⌘R` / `⌘⇧R` | In the list these reload the list. Allowed on read-only instances.             |
| Show sibling applications   |              | The others the same ApplicationSet generated.                                  |
| Open source, commit, web UI |              | Links to commits and folders work for GitHub and GitLab.                       |

🔒 Asks first, naming the instance and saying when it is production. Hidden where **Allow sync** is off.

### Logs

One line per row, newest first, following new ones. A structured line shows its message, and `↵` shows
the rest. Typing filters the lines that are loaded. **Search Older Logs Too** (`⌘F`) has the server search
further back. The menu picks a container, or one from before its last restart, which is where the reason
for a crash usually is.

### What still needs the web UI

Creating or deleting an application, editing its manifests or parameters, project and repository
settings, and the web terminal. For a shell, copy the `kubectl exec` command.

## 🔄 Sync options

An untouched form sends an empty body, meaning "sync with the application's own settings". The
form shows in one line what it will send, and everything but a dry run asks for confirmation
naming the application, the instance and its environment.

| Control                | Request field                                     |
| ---------------------- | ------------------------------------------------- |
| Revision               | `revision`                                        |
| Prune                  | `prune`                                           |
| Dry run                | `dryRun`                                          |
| Apply only, skip hooks | `strategy.apply`                                  |
| Force                  | `strategy.apply.force` or `strategy.hook.force`   |
| Replace                | `syncOptions += Replace=true`                     |
| Server-side apply      | `syncOptions += ServerSideApply=true`             |
| Prune last             | `syncOptions += PruneLast=true`                   |
| Skip schema validation | `syncOptions += Validate=false`                   |
| Retry, retry limit     | `retryStrategy`, backoff 5s doubling capped at 3m |

🔒 Where **Allow sync** is off nothing that makes a change is offered, and the client refuses it
independently of the UI. Argo CD's own permissions apply either way.

## 📊 Menu bar

Run **Monitor** once and the icon installs itself next to the clock. Nothing happens
inside Raycast, which is expected. If it does not appear, a full macOS menu bar is usually
dropping it silently.

| Title              | Meaning                                                           |
| ------------------ | ----------------------------------------------------------------- |
| 🐙 icon alone      | everything healthy and synced                                     |
| `2 degraded`       | leads with the most urgent count; the breakdown is in the tooltip |
| `3 missing`        | nothing degraded                                                  |
| `5 out of sync`    | nothing degraded or missing                                       |
| `prod unreachable` | shown only once nothing else is known to be wrong                 |

## 📡 Reachability

Every instance is probed before it is queried, so a disconnected VPN is reported in under a
second and lists still render from cache. `⌘T` re-probes; the result is cached for 30 seconds.

| Dot | Means                                                                                          |
| --- | ---------------------------------------------------------------------------------------------- |
| 🟢  | answered 2xx, with the server version and the round-trip time                                  |
| 🟠  | answered, but not 2xx or without a version. Wrong URL, a proxy in the way, or a broken server. |
| 🔴  | nothing answered. Check your VPN.                                                              |
| ⚪  | not probed yet                                                                                 |

## 🩺 Troubleshooting

| Symptom                                                | Fix                                                                                                                                                                                               |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "There is no single sign-on session yet"               | **Log in with Single Sign-On**. If it fails naming `oidc.cliClientID`, the provider client is not public yet.                                                                                     |
| "No API token stored"                                  | **Set API token**. An empty or missing value counts as no token, and a store is verified by reading it back.                                                                                      |
| 🔴 "unreachable, check your VPN"                       | Connect the VPN, then `⌘T` in Manage Instances or `⌘⇧R` in the search command.                                                                                                                    |
| 🟠 amber dot with a status                             | The instance answered something other than 2xx on `/api/version`. Usually the URL points at something that is not an ArgoCD.                                                                      |
| "cached 12 min ago, refresh failed"                    | The cached list is shown on purpose. The reason is in the section subtitle; `⌘R` retries that instance alone.                                                                                     |
| Search ApplicationSets is empty                        | Open Search Applications once so the reconstruction has a cache. [Why](https://github.com/PixiBixi/raycast-argocd/blob/main/openwiki/domain/argocd-api.md#applicationsets-are-filtered-silently). |
| Sync, restart or delete is missing                     | **Allow sync** is off for that instance.                                                                                                                                                          |
| "Your Google Cloud login has expired"                  | `gcloud auth login` in a terminal. The port forward can't reach the cluster without it.                                                                                                           |
| "Port 18080 on this Mac is in use"                     | Something else holds the port that the server's own address names, often a port forward you started by hand. Stop it.                                                                             |
| Port forward up, but Argo CD "didn't answer over HTTP" | The server speaks HTTPS inside the cluster, or the service is not Argo CD.                                                                                                                        |
| Results are truncated                                  | The list renders at most `Max Results` rows. Narrow the search.                                                                                                                                   |

## 🧰 Development

```sh
npm test && npm run typecheck && npm run lint && npm run build
```

`tests/ui` renders the screens without Raycast, against a stand-in for its API. `throwaway-server.test.ts`
runs every read and change against a real Argo CD on this machine, and explains how.

`npm run build` writes into Raycast's own extensions folder. To check a build without that, use
`npx ray build -o <folder>`.

## 📚 The original's documentation

- [Quickstart](https://github.com/PixiBixi/raycast-argocd/blob/main/openwiki/quickstart.md)
- [Layering](https://github.com/PixiBixi/raycast-argocd/blob/main/openwiki/architecture/layering.md)
- [Read path](https://github.com/PixiBixi/raycast-argocd/blob/main/openwiki/architecture/read-path.md)
- [What the Argo CD API does not do](https://github.com/PixiBixi/raycast-argocd/blob/main/openwiki/domain/argocd-api.md)

## 📄 Licence

MIT, the original author's. See [`LICENSE`](LICENSE).
