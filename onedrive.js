import {
  decryptPayload,
  encryptPayload,
  isEncryptedEnvelope,
  isValidPassphrase
} from './crypto.js';
import {
  commitSyncMerge,
  getActiveHierarchyCounts,
  getAllData,
  getMeta,
  mergeDatasets,
  setMeta,
  validateRemotePayload
} from './db.js';

const AZURE_AUTH_ENDPOINT = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize';
const AZURE_TOKEN_ENDPOINT = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
const GRAPH_APPROOT_ITEM =
  'https://graph.microsoft.com/v1.0/me/drive/special/approot:/tactical-field-data.json';
const GRAPH_APPROOT_CONTENT =
  'https://graph.microsoft.com/v1.0/me/drive/special/approot:/tactical-field-data.json:/content';

const OAUTH_SCOPE = 'Files.ReadWrite.AppFolder offline_access';
const PKCE_STORAGE_KEY = 'tfc_pkce_tx';
const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRUSTED_DOWNLOAD_DOMAINS = [
  'graph.microsoft.com',
  '1drv.com',
  'livefilestore.com',
  'storage.live.com',
  'sharepoint.com',
  'svc.ms',
  'onedrive.com',
  'microsoftpersonalcontent.com'
];

export function isTrustedDownloadUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return TRUSTED_DOWNLOAD_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export function isIosStandalonePwa() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.navigator.standalone === true;
  return Boolean(isIos && standalone);
}

export class AuthRequiredError extends Error {
  constructor(message = 'OneDrive hisobiga qayta ulanish talab qilinadi.') {
    super(message);
    this.name = 'AuthRequiredError';
  }
}

export function isValidClientId(clientId) {
  return typeof clientId === 'string' && GUID_REGEX.test(clientId.trim());
}

export function getRedirectUri() {
  const url = new URL(window.location.href);
  let pathname = url.pathname || '/';
  if (pathname.endsWith('/index.html')) {
    pathname = pathname.slice(0, -'index.html'.length);
  }
  return `${url.origin}${pathname}`;
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function generatePkcePair() {
  const verifierBytes = new Uint8Array(64);
  crypto.getRandomValues(verifierBytes);
  const codeVerifier = base64UrlEncode(verifierBytes);

  const encoder = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(codeVerifier));
  const codeChallenge = base64UrlEncode(new Uint8Array(digest));

  const stateBytes = new Uint8Array(24);
  crypto.getRandomValues(stateBytes);
  const state = base64UrlEncode(stateBytes);

  return { codeVerifier, codeChallenge, state };
}

export async function startOAuthLogin(clientId, { autoSync = false } = {}) {
  const cleanClientId = (clientId || '').trim();
  if (!isValidClientId(cleanClientId)) {
    throw new Error("Azure Client ID noto'g'ri formatda. Sozlamalarda UUID formatida kiriting.");
  }

  const redirectUri = getRedirectUri();
  const { codeVerifier, codeChallenge, state } = await generatePkcePair();

  sessionStorage.setItem(
    PKCE_STORAGE_KEY,
    JSON.stringify({
      state,
      codeVerifier,
      redirectUri,
      clientId: cleanClientId,
      createdAt: Date.now(),
      autoSync: Boolean(autoSync)
    })
  );

  const params = new URLSearchParams({
    client_id: cleanClientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    response_mode: 'query',
    scope: OAUTH_SCOPE,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    state,
    prompt: 'select_account'
  });

  window.location.assign(`${AZURE_AUTH_ENDPOINT}?${params.toString()}`);
}

async function exchangeToken(bodyParams) {
  const response = await fetch(AZURE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: new URLSearchParams(bodyParams).toString(),
    cache: 'no-store'
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const desc = data.error_description || data.error || `HTTP ${response.status}`;
    throw new Error(`Microsoft token xatosi: ${desc}`);
  }

  if (typeof data.access_token !== 'string' || !data.access_token) {
    throw new Error('Microsoft javobida access_token topilmadi.');
  }

  const parsedExpires = Number(data.expires_in);
  const expiresInSec = Number.isFinite(parsedExpires) && parsedExpires > 0 ? parsedExpires : 3600;
  return {
    accessToken: data.access_token,
    refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : '',
    expiresAt: Date.now() + expiresInSec * 1000,
    scope: typeof data.scope === 'string' ? data.scope : OAUTH_SCOPE,
    clientId: typeof bodyParams.client_id === 'string' ? bodyParams.client_id : '',
    updatedAt: Date.now()
  };
}

export async function handleOAuthCallbackIfPresent() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const state = params.get('state');
  const error = params.get('error');
  const errorDescription = params.get('error_description');

  if (!code && !error) {
    return { handled: false };
  }

  const rawTx = sessionStorage.getItem(PKCE_STORAGE_KEY);
  sessionStorage.removeItem(PKCE_STORAGE_KEY);

  // Immediately clear sensitive query parameters from browser URL
  window.history.replaceState({}, document.title, getRedirectUri());

  if (error) {
    throw new Error(`OneDrive kirish bekor qilindi: ${errorDescription || error}`);
  }

  let tx = null;
  try {
    tx = rawTx ? JSON.parse(rawTx) : null;
  } catch {
    tx = null;
  }

  if (!tx || !tx.state || !state || tx.state !== state) {
    throw new Error("OAuth xavfsizlik tekshiruvi (state) mos kelmadi. Qayta urinib ko'ring.");
  }

  if (typeof tx.createdAt !== 'number' || Date.now() - tx.createdAt > 15 * 60 * 1000) {
    throw new Error("OAuth sessiyasi eskirgan. Qaytadan ulaning.");
  }

  const authState = await exchangeToken({
    client_id: tx.clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: tx.redirectUri,
    code_verifier: tx.codeVerifier,
    scope: OAUTH_SCOPE
  });

  await setMeta('authState', authState);
  return {
    handled: true,
    autoSync: Boolean(tx.autoSync),
    authState
  };
}

async function refreshAuthToken(clientId, currentAuth) {
  if (!currentAuth || !currentAuth.refreshToken) {
    await setMeta('authState', null);
    throw new AuthRequiredError();
  }
  try {
    const nextAuth = await exchangeToken({
      client_id: clientId,
      grant_type: 'refresh_token',
      refresh_token: currentAuth.refreshToken,
      scope: OAUTH_SCOPE
    });
    if (!nextAuth.refreshToken) {
      nextAuth.refreshToken = currentAuth.refreshToken;
    }
    await setMeta('authState', nextAuth);
    return nextAuth;
  } catch {
    await setMeta('authState', null);
    throw new AuthRequiredError('OneDrive sessiya muddati tugagan. Qaytadan kiring.');
  }
}

export async function getValidAccessToken(clientId, forceRefresh = false) {
  const cleanClientId = (clientId || '').trim();
  if (!isValidClientId(cleanClientId)) {
    throw new Error('Azure Client ID kiritilmagan.');
  }
  let auth = await getMeta('authState', null);
  if (!auth || typeof auth.accessToken !== 'string' || !auth.accessToken) {
    throw new AuthRequiredError();
  }
  if (auth.clientId && auth.clientId !== cleanClientId) {
    throw new AuthRequiredError("Azure Client ID o'zgargan. Qaytadan kiring.");
  }

  const needsRefresh = forceRefresh || typeof auth.expiresAt !== 'number' || auth.expiresAt - Date.now() < 60_000;
  if (needsRefresh) {
    auth = await refreshAuthToken(cleanClientId, auth);
  }
  return auth.accessToken;
}

export async function disconnectOneDrive() {
  await setMeta('authState', null);
}

async function fetchRemoteDataset(accessToken, passphrase) {
  const metaResp = await fetch(GRAPH_APPROOT_ITEM, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`
    },
    cache: 'no-store'
  });

  if (metaResp.status === 404) {
    return { exists: false, eTag: null, dataset: null, wasLegacyPlaintext: false };
  }
  if (metaResp.status === 401) {
    throw new AuthRequiredError('Token yaroqsiz.');
  }
  if (!metaResp.ok) {
    const errText = await metaResp.text().catch(() => '');
    throw new Error(`OneDrive o'qish xatosi (${metaResp.status}): ${errText.slice(0, 200)}`);
  }

  const itemMeta = await metaResp.json();
  const eTag = typeof itemMeta.eTag === 'string' ? itemMeta.eTag : null;
  const downloadUrl = itemMeta['@microsoft.graph.downloadUrl'];

  let contentResp;
  if (isTrustedDownloadUrl(downloadUrl)) {
    // Pre-authenticated URL must NOT receive Authorization header
    contentResp = await fetch(downloadUrl, { method: 'GET', cache: 'no-store' });
  } else if (typeof downloadUrl === 'string' && downloadUrl) {
    let badHost = '';
    try {
      badHost = new URL(downloadUrl).hostname;
    } catch {
      badHost = 'invalid-url';
    }
    throw new Error(`OneDrive yuklash manzili ishonchsiz domen ko'rsatdi (${badHost}).`);
  } else {
    contentResp = await fetch(GRAPH_APPROOT_CONTENT, {
      method: 'GET',
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: 'no-store'
    });
  }

  if (!contentResp.ok) {
    throw new Error(`OneDrive fayl yuklash xatosi (${contentResp.status}).`);
  }

  const rawText = await contentResp.text();
  if (!rawText.trim()) {
    return { exists: true, eTag, dataset: null, wasLegacyPlaintext: false };
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("OneDrive'dagi tactical-field-data.json fayli buzilgan (noto'g'ri JSON).");
  }

  let wasLegacyPlaintext = false;
  let plainPayload = parsed;
  if (isEncryptedEnvelope(parsed)) {
    plainPayload = await decryptPayload(parsed, passphrase);
  } else {
    wasLegacyPlaintext = true;
  }

  return {
    exists: true,
    eTag,
    dataset: validateRemotePayload(plainPayload),
    wasLegacyPlaintext
  };
}

async function uploadDataset(accessToken, dataset, passphrase, { exists = true, eTag = null } = {}) {
  const encryptedBody = await encryptPayload(dataset, passphrase);
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json'
  };
  if (eTag) {
    headers['If-Match'] = eTag;
  } else if (!exists) {
    headers['If-None-Match'] = '*';
  }

  const putResp = await fetch(GRAPH_APPROOT_CONTENT, {
    method: 'PUT',
    headers,
    body: JSON.stringify(encryptedBody)
  });

  return putResp;
}

export async function syncWithOneDrive(clientId, passphrase) {
  const cleanPass = typeof passphrase === 'string' ? passphrase.trim() : '';
  if (!isValidPassphrase(cleanPass)) {
    throw new Error("Avval Sozlamalarda shifrlash kalitini (kamida 8 belgi) kiriting.");
  }

  let token = await getValidAccessToken(clientId, false);

  const fetchWithAuthRetry = async () => {
    try {
      return await fetchRemoteDataset(token, cleanPass);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        token = await getValidAccessToken(clientId, true);
        return await fetchRemoteDataset(token, cleanPass);
      }
      throw err;
    }
  };

  let remote = await fetchWithAuthRetry();
  let migratedFromPlaintext = remote.wasLegacyPlaintext;

  const syncStartRev = await getMeta('localRev', 0);
  const local = await getAllData();
  let merged = mergeDatasets(local, remote.dataset);

  let putResp = await uploadDataset(token, merged, cleanPass, remote);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (putResp.status === 401) {
      token = await getValidAccessToken(clientId, true);
      putResp = await uploadDataset(token, merged, cleanPass, remote);
      continue;
    }
    if (putResp.status === 412) {
      remote = await fetchWithAuthRetry();
      migratedFromPlaintext = migratedFromPlaintext || remote.wasLegacyPlaintext;
      merged = mergeDatasets(merged, remote.dataset);
      putResp = await uploadDataset(token, merged, cleanPass, remote);
      continue;
    }
    break;
  }

  if (!putResp.ok) {
    const errText = await putResp.text().catch(() => '');
    throw new Error(`OneDrive saqlash xatosi (${putResp.status}): ${errText.slice(0, 200)}`);
  }

  const { dataset: finalDataset, hadConcurrentLocalEdits } = await commitSyncMerge(
    syncStartRev,
    merged
  );

  return {
    merged: finalDataset,
    hadConcurrentLocalEdits,
    migratedFromPlaintext,
    activeCounts: getActiveHierarchyCounts(finalDataset)
  };
}
