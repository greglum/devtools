---
'@tanstack/devtools-event-bus': patch
---

Close the `BroadcastChannel` in `ClientEventBus.stop()` and open it in `start()`, preventing duplicate same-tab event delivery and stale cross-tab relays after the devtools unmount and remount.
