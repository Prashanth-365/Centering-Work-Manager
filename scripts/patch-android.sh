#!/usr/bin/env bash
# Idempotent tweaks to the freshly-generated android/ project.
# The android/ folder is NOT committed — it is created by `npx cap add android`
# in CI. Run this script right after that, before `npx cap sync android`.
set -euo pipefail

ANDROID_DIR="android"
if [ ! -d "$ANDROID_DIR" ]; then
  echo "patch-android: '$ANDROID_DIR' not found — run 'npx cap add android' first." >&2
  exit 1
fi

VARS="$ANDROID_DIR/variables.gradle"
MANIFEST="$ANDROID_DIR/app/src/main/AndroidManifest.xml"
APP_GRADLE="$ANDROID_DIR/app/build.gradle"
ROOT_GRADLE="$ANDROID_DIR/build.gradle"
UPI_PLUGIN_SOURCE="android-plugins/upi-intent/UpiIntentPlugin.java"

# 1. SDK versions compatible with JDK 17 / AGP 8 (idempotent: rewrites the numbers).
if [ -f "$VARS" ]; then
  sed -i -E "s/minSdkVersion = [0-9]+/minSdkVersion = 23/" "$VARS"
  sed -i -E "s/compileSdkVersion = [0-9]+/compileSdkVersion = 34/" "$VARS"
  sed -i -E "s/targetSdkVersion = [0-9]+/targetSdkVersion = 34/" "$VARS"
  echo "patch-android: ensured SDK versions (min 23 / compile 34 / target 34)."
else
  echo "patch-android: WARNING variables.gradle not found, skipping SDK patch." >&2
fi

# 2. Ensure INTERNET permission exists (idempotent — Capacitor usually adds it).
if [ -f "$MANIFEST" ]; then
  if ! grep -q 'android.permission.INTERNET' "$MANIFEST"; then
    sed -i 's#<application#<uses-permission android:name="android.permission.INTERNET" />\n\n    <application#' "$MANIFEST"
    echo "patch-android: added INTERNET permission."
  else
    echo "patch-android: INTERNET permission already present."
  fi
else
  echo "patch-android: WARNING AndroidManifest.xml not found, skipping permission patch." >&2
fi

# 2a. Declare camera access for ML Kit QR scanning (idempotent).
if [ -f "$MANIFEST" ]; then
  if ! grep -q 'android.permission.CAMERA' "$MANIFEST"; then
    sed -i 's#<application#<uses-permission android:name="android.permission.CAMERA" />\n\n    <application#' "$MANIFEST"
    echo "patch-android: added CAMERA permission."
  else
    echo "patch-android: CAMERA permission already present."
  fi
  if ! grep -q 'android.hardware.camera' "$MANIFEST"; then
    sed -i 's#<application#<uses-feature android:name="android.hardware.camera" android:required="false" />\n\n    <application#' "$MANIFEST"
    echo "patch-android: added optional camera feature."
  else
    echo "patch-android: camera feature declaration already present."
  fi
  if ! grep -q 'android:scheme="upi"' "$MANIFEST"; then
    sed -i 's#<application#<queries>\n        <intent>\n            <action android:name="android.intent.action.VIEW" />\n            <data android:scheme="upi" />\n        </intent>\n    </queries>\n\n    <application#' "$MANIFEST"
    echo "patch-android: added UPI scheme package visibility query."
  else
    echo "patch-android: UPI scheme package visibility query already present."
  fi
fi

# 3. Register the OAuth deep-link intent-filter on MainActivity so the Chrome
#    Custom-Tab sign-in can hand the token back via
#    `app.centering.manager://oauth-success` (see src/lib/drive.ts). The app
#    manifest has a single <activity> (MainActivity); idempotent via the grep.
if [ -f "$MANIFEST" ]; then
  if ! grep -q 'android:scheme="app.centering.manager"' "$MANIFEST"; then
    sed -i 's#</activity>#    <intent-filter>\n                <action android:name="android.intent.action.VIEW" />\n                <category android:name="android.intent.category.DEFAULT" />\n                <category android:name="android.intent.category.BROWSABLE" />\n                <data android:scheme="app.centering.manager" android:host="oauth-success" />\n            </intent-filter>\n        </activity>#' "$MANIFEST"
    echo "patch-android: added OAuth deep-link intent-filter."
  else
    echo "patch-android: OAuth deep-link intent-filter already present."
  fi
else
  echo "patch-android: WARNING AndroidManifest.xml not found, skipping deep-link patch." >&2
fi

# 4. Consistent signing + version. android/ is regenerated every CI run, so we
#    append (once) an extra `android {}` block to the app module's build.gradle:
#      - versionCode / versionName from CI env (auto-incrementing, readable), so
#        Android never blocks an update as a "downgrade".
#      - a release signingConfig from a decoded keystore + env-supplied creds,
#        applied to BOTH debug and release builds so every APK carries the SAME
#        signature and installs in-place over the previous version.
#    When no keystore was decoded (secret unset), only the version is set and the
#    build falls back to the default debug key.
KEYSTORE="$ANDROID_DIR/app/release.keystore"
if [ -f "$APP_GRADLE" ]; then
  if grep -q 'cwm-signing' "$APP_GRADLE"; then
    echo "patch-android: version/signing block already present."
  else
    {
      echo ''
      echo '// cwm-signing — injected by scripts/patch-android.sh (android/ is regenerated each build)'
      echo 'android {'
      echo '    defaultConfig {'
      echo '        versionCode = (System.getenv("CWM_VERSION_CODE") ?: "1").toInteger()'
      echo '        versionName = (System.getenv("CWM_VERSION_NAME") ?: "0.1.2")'
      echo '    }'
      if [ -f "$KEYSTORE" ]; then
        echo '    signingConfigs {'
        echo '        release {'
        echo '            storeFile file("release.keystore")'
        echo '            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")'
        echo '            keyAlias System.getenv("ANDROID_KEY_ALIAS")'
        echo '            keyPassword System.getenv("ANDROID_KEY_PASSWORD")'
        echo '        }'
        echo '    }'
        echo '    buildTypes {'
        echo '        debug { signingConfig signingConfigs.release }'
        echo '        release { signingConfig signingConfigs.release }'
        echo '    }'
      fi
      echo '}'
    } >> "$APP_GRADLE"
    if [ -f "$KEYSTORE" ]; then
      echo "patch-android: injected versionCode/Name + release signingConfig (debug + release)."
    else
      echo "patch-android: injected versionCode/Name (no keystore — default debug signing)."
    fi
  fi
else
  echo "patch-android: WARNING app/build.gradle not found, skipping version/signing patch." >&2
fi

# 5. Enable the Google Sign-In SDK required by the native Firebase Auth plugin.
if [ -f "$VARS" ] && ! grep -q '^ext.rgcfaIncludeGoogle' "$VARS"; then
  printf '\next.rgcfaIncludeGoogle = true\n' >> "$VARS"
  echo "patch-android: enabled native Google Sign-In dependency."
fi

# 6. Apply Google Services plugin to provide Firebase resources (including the
#    OAuth web client ID used by native Google sign-in).
if [ -f "$ROOT_GRADLE" ] && ! grep -q 'com.google.gms:google-services' "$ROOT_GRADLE"; then
  sed -i '/dependencies {/a\        classpath "com.google.gms:google-services:4.4.2"' "$ROOT_GRADLE"
fi
if [ -f "$APP_GRADLE" ] && ! grep -q "apply plugin: 'com.google.gms.google-services'" "$APP_GRADLE"; then
  printf "\napply plugin: 'com.google.gms.google-services'\n" >> "$APP_GRADLE"
  echo "patch-android: enabled Google Services resources in app module."
fi

# 7. Copy and register the custom Capacitor 6 UPI intent plugin. The Android
#    project is generated each build, so both operations are safe to repeat.
MAIN_ACTIVITY=$(find "$ANDROID_DIR/app/src/main/java" -name MainActivity.java -print -quit)
if [ ! -f "$UPI_PLUGIN_SOURCE" ] || [ -z "$MAIN_ACTIVITY" ]; then
  echo "patch-android: ERROR UPI plugin source or generated MainActivity.java not found." >&2
  exit 1
fi
PLUGIN_DIR="$ANDROID_DIR/app/src/main/java/app/centering/manager/plugins"
mkdir -p "$PLUGIN_DIR"
cp "$UPI_PLUGIN_SOURCE" "$PLUGIN_DIR/UpiIntentPlugin.java"
python3 - "$MAIN_ACTIVITY" <<'PY'
from pathlib import Path
import re
import sys

activity_path = Path(sys.argv[1])
activity = activity_path.read_text()
plugin_import = "import app.centering.manager.plugins.UpiIntentPlugin;"
if plugin_import not in activity:
    activity = re.sub(r"(package [^;]+;\s*)", r"\1\n" + plugin_import + "\n", activity, count=1)

if "registerPlugin(UpiIntentPlugin.class)" not in activity:
    on_create = re.search(r"(public\s+void\s+onCreate\s*\(\s*Bundle\s+\w+\s*\)\s*\{)", activity)
    if on_create:
        super_call = re.search(r"super\.onCreate\s*\(\s*\w+\s*\)\s*;", activity[on_create.end():])
        if not super_call:
            raise SystemExit("MainActivity onCreate does not call super.onCreate")
        insert_at = on_create.end() + super_call.start()
        activity = activity[:insert_at] + "registerPlugin(UpiIntentPlugin.class);\n        " + activity[insert_at:]
    else:
        class_decl = re.search(r"(public\s+class\s+MainActivity\s+extends\s+BridgeActivity\s*\{)", activity)
        if not class_decl:
            raise SystemExit("Could not locate the generated BridgeActivity class")
        method = "\n    @Override\n    public void onCreate(android.os.Bundle savedInstanceState) {\n        registerPlugin(UpiIntentPlugin.class);\n        super.onCreate(savedInstanceState);\n    }\n"
        activity = activity[:class_decl.end()] + method + activity[class_decl.end():]
activity_path.write_text(activity)
PY
echo "patch-android: copied and registered UpiIntentPlugin."

echo "patch-android: done."
