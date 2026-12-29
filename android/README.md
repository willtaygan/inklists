# InkLists for Android, made for the Mudita Kompakt

Shared lists on an E Ink phone: black and white, no animation, main buttons at the bottom. It works without a signal and sends your
changes when there is one. It talks only to the InkLists server whose address you type at sign-in, over https.

- `core/`: the phone's half of syncing, in plain Kotlin. The rules are in [`docs/API.md`](../docs/API.md).
- `app/`: the screens, with [Mudita Mindful Design](https://github.com/mudita/MMD).

## Build and test

You need JDK 17 (`JAVA_HOME`), the Android SDK with platform 35 (`ANDROID_HOME`), Node and PHP 8.3. Run these from the top folder of the repository.

| | |
|---|---|
| Build a test app | `(cd android && ./gradlew :app:assembleDebug)`, then `android/app/build/outputs/apk/debug/app-debug.apk` |
| Test syncing, on this computer | `node android/test.mjs` |
| Test the whole app | `node android/test.mjs phone`, with an Android 12 emulator running (480 x 800, density 240) |

Both tests start their own private server with an empty database. The second clears InkLists on the emulator and refuses to touch a real phone.

## Good to know

- It checks for news when opened, when a list is opened, after an edit and on Refresh. A list left open does not change by itself, unless
  the last try failed: then it tries again when the signal returns.
- Nothing is sent while the app is closed. Unsent changes are kept and go the next time it is opened with a signal.
- Inviting people and signing out other devices are done in the web app.
- There is no release key yet, so only test builds. An app signed with one key cannot be updated by an app signed with another.
