---
'@tanstack/devtools-bundler-core': patch
---

Quote package specifiers containing `^` when `installPackage` runs through `cmd.exe` on Windows so caret version ranges (such as `@tanstack/react-form@^1.23.0` from marketplace version bumps) are preserved instead of having `^` stripped as an escape character.
