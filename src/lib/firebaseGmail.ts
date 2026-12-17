import { initializeApp, getApps } from 'firebase/app';
import { getAuth, GoogleAuthProvider, onAuthStateChanged, signInWithPopup, type User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

const app = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
];

const provider = new GoogleAuthProvider();
for (const scope of SCOPES) {
  provider.addScope(scope);
}

// Strictly in-memory Gmail OAuth access token (never stored in localStorage or sessionStorage)
let cachedGmailAccessToken: string | null = null;
let isSigningIn = false;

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

export async function signInWithGoogleWorkspace(): Promise<{ user: User; accessToken: string }> {
  isSigningIn = true;
  try {
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Google sign-in completed, but no Workspace access token was returned.');
    }
    cachedGmailAccessToken = credential.accessToken;
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isSigningIn = false;
  }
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
