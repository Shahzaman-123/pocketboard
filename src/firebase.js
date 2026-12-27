// Firebase Auth wiring (Google sign-in + email verification).
// Config comes from VITE_FIREBASE_* env vars, or from the Worker's
// /api/auth/config at runtime. With neither, Firebase is honestly reported
// as not connected and local email accounts remain the working path.
// No keys are hardcoded here.
import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth, GoogleAuthProvider, signInWithPopup,
  createUserWithEmailAndPassword, signInWithEmailAndPassword,
  sendEmailVerification, signOut as firebaseSignOut,
} from 'firebase/auth';

let cached = null; // { enabled, auth }
let initPromise = null;

function envConfig() {
  const e = import.meta.env || {};
  const c = {
    apiKey: e.VITE_FIREBASE_API_KEY, authDomain: e.VITE_FIREBASE_AUTH_DOMAIN,
    projectId: e.VITE_FIREBASE_PROJECT_ID, appId: e.VITE_FIREBASE_APP_ID,
    storageBucket: e.VITE_FIREBASE_STORAGE_BUCKET, messagingSenderId: e.VITE_FIREBASE_MESSAGING_SENDER_ID,
  };
  return c.apiKey && c.authDomain && c.projectId && c.appId ? c : null;
}

export async function loadFirebaseClient() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    let config = envConfig();
    if (!config) {
      try {
        const res = await fetch('/api/auth/config', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json();
          if (data.firebaseEnabled && data.firebaseConfig?.apiKey) config = data.firebaseConfig;
        }
      } catch { /* local-only mode */ }
    }
    if (!config) { cached = { enabled: false, auth: null }; return cached; }
    const app = getApps().length ? getApps()[0] : initializeApp(config);
    cached = { enabled: true, auth: getAuth(app) };
    return cached;
  })();
  return initPromise;
}

const NOT_CONNECTED = 'Google sign-in is not connected yet. Set VITE_FIREBASE_* env vars (see .env.example) or FIREBASE_* on the Worker, and add this domain to Firebase authorized domains. Email sign-up below works now.';

export async function signInWithGoogleFirebase() {
  const { enabled, auth } = await loadFirebaseClient();
  if (!enabled || !auth) throw new Error(NOT_CONNECTED);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return { email: cred.user.email, name: cred.user.displayName || '', emailVerified: cred.user.emailVerified, idToken: await cred.user.getIdToken(true) };
}

export async function signUpWithEmailFirebase(email, password) {
  const { enabled, auth } = await loadFirebaseClient();
  if (!enabled || !auth) throw new Error(NOT_CONNECTED);
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  await sendEmailVerification(cred.user);
  return { email: cred.user.email, name: cred.user.displayName || '', emailVerified: cred.user.emailVerified, verificationSent: true };
}

export async function signInWithEmailFirebase(email, password) {
  const { enabled, auth } = await loadFirebaseClient();
  if (!enabled || !auth) throw new Error(NOT_CONNECTED);
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return { email: cred.user.email, name: cred.user.displayName || '', emailVerified: cred.user.emailVerified };
}

export async function resendFirebaseVerification() {
  const { enabled, auth } = await loadFirebaseClient();
  if (!enabled || !auth?.currentUser) throw new Error('Sign in with Google/Firebase first to resend a verification email.');
  await sendEmailVerification(auth.currentUser);
  return true;
}

export async function signOutFirebase() {
  if (cached?.auth) { try { await firebaseSignOut(cached.auth); } catch { /* ignore */ } }
}
