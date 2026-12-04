const AAD_BYTES = new TextEncoder().encode('axionlab-tfc-v1');
const PBKDF2_ITERATIONS = 250000;
const SALT_LEN = 16;
const IV_LEN = 12;

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || !b64) {
    throw new Error('Shifrlangan maʼlumot base64 formati noto‘g‘ri.');
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function generateStrongPassphrase() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const raw = new Uint8Array(24);
  crypto.getRandomValues(raw);
  const chars = [];
  for (let i = 0; i < raw.length; i += 1) {
    chars.push(alphabet[raw[i] % alphabet.length]);
    if ((i + 1) % 6 === 0 && i !== raw.length - 1) {
      chars.push('-');
    }
  }
  return `AXL-${chars.join('')}`;
}

export function isValidPassphrase(passphrase) {
  return typeof passphrase === 'string' && passphrase.trim().length >= 8;
}

async function deriveAesKey(passphrase, saltBytes, iterations, usages) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256'
    },
    keyMaterial,
    {
      name: 'AES-GCM',
      length: 256
    },
    false,
    usages
  );
}

export function isEncryptedEnvelope(raw) {
  return Boolean(
    raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      raw.encrypted === true &&
      raw.alg === 'AES-256-GCM'
  );
}

export async function encryptPayload(payloadObj, passphrase) {
  const cleanPass = typeof passphrase === 'string' ? passphrase.trim() : '';
  if (!isValidPassphrase(cleanPass)) {
    throw new Error("Shifrlash kaliti kamida 8 ta belgidan iborat bo'lishi kerak.");
  }

  const salt = new Uint8Array(SALT_LEN);
  const iv = new Uint8Array(IV_LEN);
  crypto.getRandomValues(salt);
  crypto.getRandomValues(iv);

  const key = await deriveAesKey(cleanPass, salt, PBKDF2_ITERATIONS, ['encrypt']);
  const plaintext = new TextEncoder().encode(JSON.stringify(payloadObj));

  const cipherBuffer = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: AAD_BYTES,
      tagLength: 128
    },
    key,
    plaintext
  );

  return {
    encrypted: true,
    version: 1,
    alg: 'AES-256-GCM',
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    salt: bytesToBase64(salt),
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer))
  };
}

export async function decryptPayload(envelope, passphrase) {
  const cleanPass = typeof passphrase === 'string' ? passphrase.trim() : '';
  if (!isValidPassphrase(cleanPass)) {
    throw new Error('Shifrlash kaliti kiritilmagan.');
  }
  if (!isEncryptedEnvelope(envelope)) {
    throw new Error('Shifrlangan konvert formati noto‘g‘ri.');
  }

  const iterations =
    typeof envelope.iterations === 'number' &&
    Number.isFinite(envelope.iterations) &&
    envelope.iterations >= 100000 &&
    envelope.iterations <= 2000000
      ? Math.floor(envelope.iterations)
      : null;
  if (!iterations) {
    throw new Error('Shifrlash KDF parametrlari yaroqsiz.');
  }

  const salt = base64ToBytes(envelope.salt);
  const iv = base64ToBytes(envelope.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);

  if (salt.length !== SALT_LEN || iv.length !== IV_LEN || ciphertext.length < 16) {
    throw new Error('Shifrlangan fayl parametrlari buzilgan.');
  }

  const key = await deriveAesKey(cleanPass, salt, iterations, ['decrypt']);

  let plainBuffer;
  try {
    plainBuffer = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: AAD_BYTES,
        tagLength: 128
      },
      key,
      ciphertext
    );
  } catch {
    throw new Error("Shifrlash kaliti noto'g'ri yoki OneDrive fayli o'zgartirilgan.");
  }

  const jsonStr = new TextDecoder().decode(plainBuffer);
  try {
    return JSON.parse(jsonStr);
  } catch {
    throw new Error('Deshifrlangan JSON tarkibi buzilgan.');
  }
}
