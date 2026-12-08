import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

// Primary Google login provider (includes Sheets + Drive.file scopes so the user's
// Google Sheet database can be synced/restored immediately after sign-in).
export const googleProvider = new GoogleAuthProvider();
googleProvider.addScope('https://www.googleapis.com/auth/spreadsheets');
googleProvider.addScope('https://www.googleapis.com/auth/drive.file');
googleProvider.setCustomParameters({ prompt: 'select_account' });

// Dedicated provider for connecting/refreshing Google Sheets Database access
export const sheetsProvider = new GoogleAuthProvider();
sheetsProvider.addScope('https://www.googleapis.com/auth/spreadsheets');
sheetsProvider.addScope('https://www.googleapis.com/auth/drive.file');
sheetsProvider.setCustomParameters({ prompt: 'select_account' });

// Strictly in-memory OAuth access token cache (never stored in localStorage/sessionStorage)
let cachedSheetsAccessToken: string | null = null;
let cachedSheetsTokenExpiresAt = 0;

onAuthStateChanged(auth, (user) => {
  if (!user) {
    cachedSheetsAccessToken = null;
    cachedSheetsTokenExpiresAt = 0;
  }
});

export function setInMemorySheetsAccessToken(token: string | null, expiresInSec = 3300): void {
  if (token && token.trim()) {
    cachedSheetsAccessToken = token.trim();
    cachedSheetsTokenExpiresAt = Date.now() + expiresInSec * 1000;
  } else {
    cachedSheetsAccessToken = null;
    cachedSheetsTokenExpiresAt = 0;
  }
}

export function getInMemorySheetsAccessToken(): string | null {
  if (!cachedSheetsAccessToken) return null;
  if (Date.now() > cachedSheetsTokenExpiresAt) {
    cachedSheetsAccessToken = null;
    cachedSheetsTokenExpiresAt = 0;
    return null;
  }
  return cachedSheetsAccessToken;
}

export async function connectGoogleSheetsAccessToken(): Promise<string> {
  const existing = getInMemorySheetsAccessToken();
  if (existing) return existing;

  const result = await signInWithPopup(auth, sheetsProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Failed to obtain Google Sheets access token.');
  }
  setInMemorySheetsAccessToken(credential.accessToken);
  return credential.accessToken;
}
