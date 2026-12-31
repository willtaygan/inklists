# InkLists for Android, made for the Mudita Kompakt

Shared lists on an E Ink phone: black and white, no animation, main buttons at the bottom. It works without a signal and sends your
changes when there is one. It talks only to the InkLists server whose address you type at sign-in, over https.

- `core/`: the phone's half of syncing, in plain Kotlin. The rules are in [`docs/API.md`](../docs/API.md).
- `app/`: the screens, with [Mudita Mindful Design](https://github.com/mudita/MMD).

**You need an InkLists server first.** The app does nothing without one: there is no shared server to sign up for. Set up your own
([what you need](../README.md#what-you-need)), or ask the person who runs your family's InkLists for an invite link.

## Build and test

You need JDK 17 (`JAVA_HOME`), the Android SDK with platform 35 (`ANDROID_HOME`), Node and PHP 8.3. Run these from the top folder of the repository.

| | |
|---|---|
| Build a test app | `(cd android && ./gradlew :app:assembleDebug)`, then `android/app/build/outputs/apk/debug/app-debug.apk` |
| Build a release | `(cd android && ./gradlew :app:assembleRelease)`, then `node android/sign.mjs KEYSTORE`; the signed app lands in `build/` |
| Test syncing, on this computer | `node android/test.mjs` |
| Test the whole app | `node android/test.mjs phone`, with an Android 12 emulator running (480 x 800, density 240) |

Both tests start their own private server with an empty database. The second clears InkLists on the emulator and refuses to touch a real phone.

## Put it on a Kompakt

**With Obtainium.** [Obtainium](https://github.com/ImranR98/Obtainium) installs apps on the Kompakt itself, and works on MuditaOS K 2.0. In Obtainium, add
`https://github.com/willtaygan/inklists` and tap install. It finds new versions the same way.

**With a computer and a USB cable.** Open Mudita Center 3.1.0 or later, go to
Manage Files > App installers, add the app file (the APK from this project's Releases page), click it and accept the warning ([Mudita's steps](https://support.mudita.com/en/support/solutions/articles/77000595285-installing-third-party-apps-via-mudita-center)).
Do the same for each new version.

**Do not put a test build on a phone you will use.** Android does not update an app with one signed by another key, so the test build would have to be
removed before a release could go on, and changes it has not sent are lost with it.

Nobody has tried InkLists itself on a real Kompakt yet: it is tested on an Android 12 emulator with the same screen size.

## Good to know

- It checks for news when opened, when a list is opened, after an edit and on Refresh. A list left open does not change by itself, unless
  the last try failed: then it tries again when the signal returns.
- New lists are private. List settings, Shared with, needs a signal: it says who sees the list and lets its maker change that. If the maker lets
  the others add people, they can do that there too.
- What the server could not keep is shown on every page until you press OK, also after a restart.
- It is always black on white, also when the phone is set to dark.
- Nothing is sent while the app is closed. Unsent changes are kept and go the next time it is opened with a signal.
- People who may invite others can do that in Settings, or from a list's Shared with. It needs a signal, and gives a link to share or copy.
- New password links, removing people and signing out other devices are done in the web app.
