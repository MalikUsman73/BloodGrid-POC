# BloodGrid Android app

The app is the BloodGrid web app inside a native Android shell (Capacitor). It opens the hosted site
(https://bloodgrid.vercel.app), so every role and flow works exactly as on the website, uses the same
Supabase project and API, and updates itself whenever the website is deployed. No secret keys are in the app.

## Install on your phone

1. Copy `BloodGrid.apk` to the phone (USB cable, Google Drive or email).
2. Open the file on the phone. Android asks to allow installs from this source; allow it once
   (Settings > Install unknown apps). This is needed because the app is not from the Play Store.
3. Tap Install, then Open. Sign in with your normal account.

## Build the APK yourself

Needs Node 20+, JDK 21 and the Android SDK (set `ANDROID_HOME`).

    ./mobile/build-app.sh

The file appears at `dist-apk/BloodGrid.apk`. This is a debug-signed build, fine for your own phone.
A Play Store release would need a release keystore.

## Bundled mode

`CAP_MODE=bundled ./mobile/build-app.sh` packs the web files inside the app instead of opening the site.
It needs `https://localhost` added to the API's `CORS_ORIGINS` setting first.

## Notes

- An internet connection is required (same as the website); offline shows a "try again" page.
- Password reset: ask for the email link from the website, then finish it in the browser.
