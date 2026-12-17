import { initializeApp, getApps } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, type User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

// Workspace scopes are requested ONLY when explicitly connecting Gmail inside the Email tab
const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
];

function createBasicGoogleProvider(loginHint?: string) {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({
    prompt: 'select_account',
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
  return provider;
}

function createWorkspaceGmailProvider(loginHint?: string) {
  const provider = new GoogleAuthProvider();
  for (const scope of GMAIL_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({
    prompt: 'consent select_account',
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
  return provider;
}

// Strictly in-memory Gmail OAuth access token (never stored in localStorage or sessionStorage)
let cachedGmailAccessToken: string | null = null;
let isSigningIn = false;
let activeAuthPopup: Promise<any> | null = null;

export function formatGoogleAuthError(err: unknown, mode: 'login' | 'gmail'): string {
  const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : '';
  const rawMessage = err instanceof Error ? err.message : String(err || '');
  const lower = rawMessage.toLowerCase();

  if (code === 'auth/popup-blocked') {
    return 'Browser blocked the Google sign-in popup. Please allow popups for this site and try again.';
  }

  if (code === 'auth/cancelled-popup-request') {
    return 'A Google sign-in window is already open. Please finish or close it and try again.';
  }

  if (code === 'auth/unauthorized-domain') {
    return `This domain (${window.location.hostname}) is not authorized in Firebase Authentication settings.`;
  }

  if (
    lower.includes('google verification process') ||
    lower.includes('access blocked') ||
    lower.includes('access_denied') ||
    code === 'auth/popup-closed-by-user'
  ) {
    if (mode === 'gmail') {
      return `Gmail authorization was closed or blocked before completion. Restricted Gmail scopes require adding your email as a Test User in Google Cloud Console (OAuth consent screen for project "${firebaseConfig.projectId}") when the app is unverified, or completing Google OAuth verification.`;
    }
    return 'Google sign-in popup was closed before completing sign-in. Please try again or use your email and password below.';
  }

  if (code.startsWith('auth/')) {
    return mode === 'gmail'
      ? `Unable to connect Gmail (${code.replace('auth/', '')}). Please try again.`
      : `Unable to sign in with Google (${code.replace('auth/', '')}). Please try again.`;
  }

  return rawMessage || (mode === 'gmail' ? 'Unable to connect Gmail.' : 'Google sign-in failed.');
}

export function initGoogleWorkspaceAuth(
  onReady: (user: User | null, accessToken: string | null) => void
) {
  return onAuthStateChanged(auth, (user) => {
    if (user && cachedGmailAccessToken) {
      onReady(user, cachedGmailAccessToken);
    } else if (!isSigningIn) {
      cachedGmailAccessToken = null;
      onReady(user, null);
    }
  });
}

// Standard Google Sign-In for app login/signup (no restricted Gmail scopes, avoids OAuth app verification block)
export async function signInWithGoogle(
  loginHint?: string
): Promise<{ user: User; accessToken?: string; idToken?: string; firebaseIdToken?: string }> {
  if (activeAuthPopup) {
    return activeAuthPopup;
  }
  isSigningIn = true;
  const run = (async () => {
    try {
      const provider = createBasicGoogleProvider(loginHint);
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      const accessToken = credential?.accessToken;
      const idToken = credential?.idToken;
      const firebaseIdToken = await result.user.getIdToken().catch(() => undefined);
      if (!accessToken && !idToken && !firebaseIdToken) {
        throw new Error('Google sign-in completed, but no identity credential was returned.');
      }
      return { user: result.user, accessToken, idToken, firebaseIdToken };
    } finally {
      isSigningIn = false;
      activeAuthPopup = null;
    }
  })();
  activeAuthPopup = run;
  return run;
}

// Incremental Gmail Workspace consent (requested only inside Dashboard -> Email tab)
export async function signInWithGoogleWorkspace(
  loginHint?: string
): Promise<{ user: User; accessToken: string }> {
  if (activeAuthPopup) {
    return activeAuthPopup;
  }
  isSigningIn = true;
  const run = (async () => {
    try {
      const provider = createWorkspaceGmailProvider(loginHint);
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);
      if (!credential?.accessToken) {
        throw new Error('Google sign-in completed, but no Gmail Workspace access token was returned.');
      }
      cachedGmailAccessToken = credential.accessToken;
      return { user: result.user, accessToken: credential.accessToken };
    } finally {
      isSigningIn = false;
      activeAuthPopup = null;
    }
  })();
  activeAuthPopup = run;
  return run;
}

export function getCachedGmailAccessToken(): string | null {
  return cachedGmailAccessToken;
}

export async function signOutGoogleWorkspace(): Promise<void> {
  cachedGmailAccessToken = null;
  await auth.signOut();
}

export interface GmailMessageSummary {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  to: string;
  date: string;
  snippet: string;
}

export async function fetchRecentGmailMessages(accessToken: string, maxResults = 8): Promise<GmailMessageSummary[]> {
  const listRes = await fetch(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${maxResults}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (listRes.status === 401) {
    cachedGmailAccessToken = null;
    throw new Error('GMAIL_UNAUTHORIZED');
  }
  if (!listRes.ok) {
    throw new Error(`Gmail API returned ${listRes.status}`);
  }
  const listData = (await listRes.json()) as { messages?: Array<{ id: string; threadId: string }> };
  const items = listData.messages || [];
  if (items.length === 0) return [];

  const details = await Promise.all(
    items.slice(0, maxResults).map(async (msg) => {
      const detailRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Date`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!detailRes.ok) return null;
      const d = (await detailRes.json()) as {
        id: string;
        threadId: string;
        snippet?: string;
        payload?: { headers?: Array<{ name: string; value: string }> };
      };
      const hdrs = d.payload?.headers || [];
      const getHdr = (name: string) =>
        hdrs.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
      return {
        id: d.id,
        threadId: d.threadId,
        subject: getHdr('Subject') || '(No subject)',
        from: getHdr('From'),
        to: getHdr('To'),
        date: getHdr('Date'),
        snippet: d.snippet || '',
      };
    })
  );

  return details.filter((x): x is GmailMessageSummary => x !== null);
}
