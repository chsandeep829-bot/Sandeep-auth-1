import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
  'application/pdf',
  'text/plain',
  'application/json',
  'application/zip',
]);

const PRIVATE_VAULT_DIR = path.resolve(process.cwd(), 'storage_private');

function ensureVaultDir() {
  if (!fs.existsSync(PRIVATE_VAULT_DIR)) {
    fs.mkdirSync(PRIVATE_VAULT_DIR, { recursive: true });
  }
}

export function isB2Configured(): boolean {
  return Boolean(
    process.env.B2_KEY_ID?.trim() &&
    process.env.B2_APPLICATION_KEY?.trim() &&
    process.env.B2_BUCKET_ID?.trim() &&
    process.env.B2_BUCKET_NAME?.trim()
  );
}

interface B2Auth {
  apiUrl: string;
  authorizationToken: string;
  downloadUrl: string;
}

async function authorizeB2(): Promise<B2Auth> {
  const keyId = process.env.B2_KEY_ID!.trim();
  const appKey = process.env.B2_APPLICATION_KEY!.trim();
  const creds = Buffer.from(`${keyId}:${appKey}`).toString('base64');
  const res = await fetch('https://api.backblazeb2.com/b2api/v2/b2_authorize_account', {
    headers: { Authorization: `Basic ${creds}` },
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Backblaze B2 authorization failed (${res.status}): ${errText}`);
  }
  const data = (await res.json()) as B2Auth;
  return data;
}

export async function testB2Connectivity(): Promise<{
  configured: boolean;
  connected: boolean;
  provider: 'backblaze_b2' | 'private_local_vault';
  bucketName?: string;
  message: string;
}> {
  if (!isB2Configured()) {
    ensureVaultDir();
    return {
      configured: false,
      connected: true,
      provider: 'private_local_vault',
      message: 'Backblaze B2 credentials are not set in environment secrets. Using private encrypted-path server vault for file storage.',
    };
  }
  try {
    await authorizeB2();
    return {
      configured: true,
      connected: true,
      provider: 'backblaze_b2',
      bucketName: process.env.B2_BUCKET_NAME?.trim(),
      message: `Connected to Backblaze B2 private bucket "${process.env.B2_BUCKET_NAME?.trim()}".`,
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      provider: 'backblaze_b2',
      bucketName: process.env.B2_BUCKET_NAME?.trim(),
      message: err instanceof Error ? err.message : 'Backblaze B2 connection failed.',
    };
  }
}

export async function storeProjectFile(params: {
  projectId: string;
  fileId: string;
  originalFilename: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{
  storageKey: string;
  storageProvider: 'backblaze_b2' | 'private_local_vault';
  sha256Hash: string;
}> {
  const safeName = path.basename(params.originalFilename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const sha256Hash = crypto.createHash('sha256').update(params.buffer).digest('hex');
  const storageKey = `${params.projectId}/${params.fileId}_${safeName}`;

  if (isB2Configured()) {
    const auth = await authorizeB2();
    const uploadUrlRes = await fetch(`${auth.apiUrl}/b2api/v2/b2_get_upload_url`, {
      method: 'POST',
      headers: {
        Authorization: auth.authorizationToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ bucketId: process.env.B2_BUCKET_ID!.trim() }),
    });
    if (!uploadUrlRes.ok) {
      throw new Error(`B2 get_upload_url failed (${uploadUrlRes.status})`);
    }
    const { uploadUrl, authorizationToken } = (await uploadUrlRes.json()) as {
      uploadUrl: string;
      authorizationToken: string;
    };

    const sha1 = crypto.createHash('sha1').update(params.buffer).digest('hex');
    const uploadRes = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        Authorization: authorizationToken,
        'X-Bz-File-Name': encodeURIComponent(storageKey),
        'Content-Type': params.mimeType,
        'Content-Length': String(params.buffer.length),
        'X-Bz-Content-Sha1': sha1,
      },
      body: new Uint8Array(params.buffer),
    });
    if (!uploadRes.ok) {
      throw new Error(`B2 upload_file failed (${uploadRes.status})`);
    }
    const uploaded = (await uploadRes.json()) as { fileId: string; fileName: string };
    return {
      storageKey: `${uploaded.fileId}::${uploaded.fileName}`,
      storageProvider: 'backblaze_b2',
      sha256Hash,
    };
  }

  // Private local vault fallback with strict path traversal confinement
  ensureVaultDir();
  const projectDir = path.resolve(PRIVATE_VAULT_DIR, params.projectId);
  if (!projectDir.startsWith(PRIVATE_VAULT_DIR + path.sep)) {
    throw new Error('Invalid storage project path');
  }
  if (!fs.existsSync(projectDir)) {
    fs.mkdirSync(projectDir, { recursive: true });
  }
  const destPath = path.resolve(PRIVATE_VAULT_DIR, storageKey);
  if (!destPath.startsWith(PRIVATE_VAULT_DIR + path.sep)) {
    throw new Error('Path traversal rejected');
  }
  fs.writeFileSync(destPath, params.buffer);

  return {
    storageKey,
    storageProvider: 'private_local_vault',
    sha256Hash,
  };
}

export async function readProjectFile(params: {
  storageKey: string;
  storageProvider: string;
}): Promise<Buffer> {
  if (params.storageProvider === 'backblaze_b2' && isB2Configured()) {
    const auth = await authorizeB2();
    const [, fileName] = params.storageKey.split('::');
    const bucketName = process.env.B2_BUCKET_NAME!.trim();
    const res = await fetch(`${auth.downloadUrl}/file/${bucketName}/${encodeURIComponent(fileName)}`, {
      headers: { Authorization: auth.authorizationToken },
    });
    if (!res.ok) {
      throw new Error(`B2 download failed (${res.status})`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  const targetPath = path.resolve(PRIVATE_VAULT_DIR, params.storageKey);
  if (!targetPath.startsWith(PRIVATE_VAULT_DIR + path.sep)) {
    throw new Error('Path traversal rejected');
  }
  if (!fs.existsSync(targetPath)) {
    throw new Error('File binary not found in storage');
  }
  return fs.readFileSync(targetPath);
}

export async function deleteStoredProjectFile(params: {
  storageKey: string;
  storageProvider: string;
}): Promise<void> {
  if (params.storageProvider === 'backblaze_b2' && isB2Configured()) {
    const auth = await authorizeB2();
    const [fileId, fileName] = params.storageKey.split('::');
    await fetch(`${auth.apiUrl}/b2api/v2/b2_delete_file_version`, {
      method: 'POST',
      headers: {
        Authorization: auth.authorizationToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fileId, fileName }),
    });
    return;
  }

  const targetPath = path.resolve(PRIVATE_VAULT_DIR, params.storageKey);
  if (!targetPath.startsWith(PRIVATE_VAULT_DIR + path.sep)) {
    throw new Error('Path traversal rejected');
  }
  if (fs.existsSync(targetPath)) {
    fs.unlinkSync(targetPath);
  }
}
