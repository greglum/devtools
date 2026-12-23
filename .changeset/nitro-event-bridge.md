---
'@tanstack/devtools-bundler-core': patch
'@tanstack/devtools-vite': patch
---

Deliver server events to the devtools when the server runs isolated from Vite, as with Nitro v3, and `@tanstack/devtools-event-client` is installed from npm. Vite externalizes the installed client, so the runtime bridge was never added to it.
