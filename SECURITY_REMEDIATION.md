# Security & Signing Key Incident Remediation Guide

## 1. Exposed Signing Credentials Remediation (Git History Scrubbing)
Because `keystore-base64.txt` and `my-upload-key.keystore` were previously committed to the public GitHub repository (`Duba92/nexus-erp`), they must be treated as permanently compromised even after being deleted from the working tree and added to `.gitignore`.

Run the following steps on a clean clone of your GitHub repository:

```bash
# 1. Install git-filter-repo (recommended over legacy filter-branch)
pip install git-filter-repo

# 2. Mirror clone the repository
git clone --mirror https://github.com/Duba92/nexus-erp.git nexus-erp-mirror.git
cd nexus-erp-mirror.git

# 3. Strip compromised signing artifacts from every commit in Git history
git filter-repo --invert-paths \
  --path keystore-base64.txt \
  --path my-upload-key.keystore \
  --path android/key.properties

# 4. Force push cleaned history back to GitHub (coordinate with all collaborators)
git push --force --all
git push --force --tags
```

## 2. Generate a Replacement Android Upload Key & Update Play Console
1. Generate a fresh upload keystore locally (never commit it to Git):
   ```bash
   keytool -genkeypair -v -storetype PKCS12 \
     -keystore ulee-upload-key-v2.jks \
     -alias ulee-upload-v2 \
     -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Export its public PEM certificate for Google Play App Signing reset:
   ```bash
   keytool -export -rfc \
     -keystore ulee-upload-key-v2.jks \
     -alias ulee-upload-v2 \
     -file ulee_upload_cert_v2.pem
   ```
3. In **Google Play Console -> Setup -> App integrity -> App signing -> Request upload key reset**, upload `ulee_upload_cert_v2.pem`.
4. Encode `ulee-upload-key-v2.jks` to Base64 and update GitHub Repository Secrets:
   - `ANDROID_KEYSTORE_BASE64`
   - `KEYSTORE_PASSWORD`
   - `KEY_PASSWORD`
   - `KEY_ALIAS` (`ulee-upload-v2`)
   - `SERVICE_ACCOUNT_JSON` (rotate if previously exposed)

## 3. Firebase Client & API Hardening
- In **Google Cloud Console -> APIs & Services -> Credentials**, restrict the Firebase Web API key (`firebase-applet-config.json`) by HTTP referrer (`https://<your-domain>/*`, `http://localhost:3000/*`) and restrict allowed APIs to Identity Toolkit, Firestore, and Firebase Installations.
- Enable **Firebase App Check** (reCAPTCHA v3) in the Firebase Console and set `VITE_FIREBASE_APP_CHECK_SITE_KEY` in deployment environment variables.

## 4. Existing User Account Migration Note
- Hardcoded Super Admin credentials and plaintext `passwordHash` fields have been removed from the client database and Firestore payloads.
- The verified bootstrap administrator (`dubadida90@gmail.com`) receives `/admins/{uid}` provisioning automatically upon verified Firebase Auth sign-in.
- Legacy company/employee accounts without Firebase Auth credentials can use **Forgot Password** (`sendPasswordResetEmail`) if registered with a real email, or be recreated/re-issued by a Company Admin or Super Admin via the Users/Employees console.
