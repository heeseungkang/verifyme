---
name: Android restricted-SMS permission ANR loop
description: Why a sideloaded SMS app self-kills on launch when re-requesting SMS perms, and the required pattern
---

On Android 13+ (incl. Android 16 / One UI 8), `RECEIVE_SMS`/`READ_SMS` are **restricted permissions**. A **sideloaded** app's `requestPermissions()` for them is **denied immediately with no dialog**.

**The trap:** requesting on every `onResume` AND re-requesting from `onRequestPermissionsResult` → request → instant-deny callback → request → … main-thread loop → **ANR → system kills the app shortly after launch**. A try/catch cannot catch an ANR.

**Required pattern:**
- Request restricted perms **at most once per process** (guard with a boolean flag set *before* the call).
- `onRequestPermissionsResult` must only refresh UI, never re-request.
- When the perm is missing, route the user to `Settings.ACTION_APPLICATION_DETAILS_SETTINGS` (app-details) to grant manually — the runtime dialog is a dead end for restricted perms on sideloaded apps. (User may also need "Allow restricted settings".)

**Why:** the OS suppresses the dialog for restricted perms on non-store installs, so the normal "request and wait for user" assumption is false; only manual Settings grant works.

**How to apply:** any sideloaded Android app needing SMS/Call-Log/other restricted perms — never loop requests; guide to Settings instead.
