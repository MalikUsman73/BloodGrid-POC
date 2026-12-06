#!/usr/bin/env bash
# Makes the Android debug APK at dist-apk/BloodGrid.apk.
# Needs Node 20+, JDK 21 and the Android SDK (ANDROID_HOME). Run from anywhere.
#   ./mobile/build-app.sh            live mode: the app opens the hosted website (default)
#   CAP_MODE=bundled ./mobile/build-app.sh   packs the web files inside the app
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${CAP_MODE:-live}" = "bundled" ]; then
  export VITE_SUPABASE_URL="${VITE_SUPABASE_URL:-https://smvyodhfgkuhrxwgwctu.supabase.co}"
  export VITE_SUPABASE_PUBLISHABLE_KEY="${VITE_SUPABASE_PUBLISHABLE_KEY:-sb_publishable_DfcNo_DGVFtoOsU0OgfVNg_LggxbmYC}"
  export VITE_API_URL="${VITE_API_URL:-https://bloodgrid-poc-production.up.railway.app}"
  npm run build
fi
cd mobile
[ -d node_modules ] || npm install
npx cap sync android
(cd android && ./gradlew assembleDebug)
mkdir -p ../dist-apk && cp android/app/build/outputs/apk/debug/app-debug.apk ../dist-apk/BloodGrid.apk
echo "APK ready: dist-apk/BloodGrid.apk"
