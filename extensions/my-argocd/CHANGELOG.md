## [Clearer lists and filters] - 2026-12-25

- An application shows one line for each resource, with its pods counted, instead of every ReplicaSet and pod.
  Opening a Deployment shows its pods, and what there is to look at and do.
- The menu next to the search box is a filter, with counts. Filters can be combined and cleared.
- The application list only marks what isn't healthy and synced.

## [Resource tree, logs and changes] - 2026-12-25

- An application opens as its live resource tree, with what its resources created under them, instead of a
  flat list. It can be searched and filtered, and keeps itself up to date.
- Logs, events, live manifests, and manifests from git.
- Restart, scale and the server's other actions, delete, sync of one resource, rollback, stopping a sync, and
  turning auto-sync on and off. Each asks first.
- Sync or refresh several applications together.
- The application list can be filtered by state and project, from the menu or in the search box, and
  applications can be pinned.

## [My Argo CD] - 2026-12-25

A fork of the Raycast Store's ArgoCD extension.

- Servers can be reached through a Kubernetes port forward that the extension starts, reuses and stops.
- Sign-in works through a port forward, including when the server's own address is not reachable.
- Sync is available on production instances, behind the same confirmation. It can be turned off per instance.
- Signing in through the bundled Dex no longer ends the `argocd` CLI's session, unless you choose to renew
  in the background.
- Each environment has its own search command, and each instance can have its own quicklink, so both can have
  a hotkey.
- Several instances can be added from a link, after a confirmation.
- An instance that needs signing in to, or can't be reached, has its own row instead of only a subtitle.
- Added a canary environment. Removed the mode that used the `argocd` CLI's session.

## [Sign-in after expiry] - 2026-12-10

- When a single sign-on or argocd CLI session expires or is revoked, Search Applications now
  starts the browser sign-in again by itself, then refreshes the instance. Instances that never
  had a session still wait for the explicit sign-in action.
- The browser tab that confirms the sign-in now closes by itself when the browser allows it,
  which is the case when the identity provider redirects straight back.

## [Dex sign-in] - 2026-10-14

- Single sign-on now works on instances that log in through ArgoCD's bundled Dex (GitHub,
  LDAP, SAML connectors...), instead of reporting that the instance has no OIDC configuration.

## [Fix SSO sign-in] - 2026-10-12

- Single sign-on no longer fails with "localhost refused to connect" when the browser login takes
  longer than the Raycast "Pop to Root Search" delay. The command now stays loaded until the
  identity provider redirects back.

## [Initial Version] - 2026-09-26

- Search applications across several ArgoCD instances at once, or one of them, with a scope
  selector that survives a relaunch. Results paint from a local cache first and refresh behind
  you.
- An application detail view that leads with the resources needing attention, then the commit
  actually deployed with its author and message, the recent deployments and who triggered each,
  and the images.
- A resources view listing every object an application manages with its sync state, health, sync
  wave, hook and prune flags, plus a per-resource diff and a ready-to-paste `kubectl` command.
- A diff of what is out of sync, shown as a unified diff with the noise Kubernetes writes itself
  filtered out.
- Search ApplicationSets, with a rollup of what each one generated and a jump to those
  applications. ApplicationSets are also reconstructed from the applications they own, so the
  list is useful even where the ApplicationSet API returns nothing.
- A sync form covering revision, prune, dry run, apply-only, force, replace, server-side apply,
  prune last, schema validation and retry, and a live status view that follows a running sync
  until it finishes.
- A menu bar command counting what is degraded, missing or out of sync across every instance,
  quiet by default until something needs attention.
- Three authentication modes: single sign-on that logs in once in a browser and renews itself
  silently, the session the `argocd` CLI already holds, and an API token.
- A reachability check per instance, so a VPN that is down is reported in under a second rather
  than after every request has timed out.
- Write operations off by default, impossible to enable on a production instance, and refused
  independently of the interface hiding them.
