/**
 * WhatsApp Flows endpoint encryption (Data API 3.0), built on Web Crypto so it
 * runs unchanged on Cloudflare Workers and Node 20+.
 *
 *   request : RSA-OAEP(SHA-256) wraps a 128-bit AES key; the body is AES-128-GCM
 *             with an IV supplied by Meta; the 16-byte GCM tag is
 *             appended to the ciphertext.
 *   response: AES-128-GCM with the SAME key and the IV with every bit flipped,
 *             tag appended, base64, sent as text/plain.
 *
 * The private key must be an UNENCRYPTED PKCS#8 PEM ("BEGIN PRIVATE KEY").
 */

class FlowDecryptError extends Error {}

const subtle = () => globalThis.crypto.subtle;

function b64ToBytes(b64) {
  return new Uint8Array(Buffer.from(String(b64), 'base64'));
}
function bytesToB64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

/** Secrets set through dashboards/CLIs often arrive with literal "\n" — normalise. */
function normalisePem(pem) {
  return String(pem || '').replace(/\\n/g, '\n').trim();
}

function pemToDer(pem) {
  const text = normalisePem(pem);
  if (/BEGIN RSA PRIVATE KEY/.test(text)) {
    throw new FlowDecryptError(
      'FLOWS_PRIVATE_KEY is PKCS#1 ("BEGIN RSA PRIVATE KEY"). Convert it: ' +
      'openssl pkcs8 -topk8 -inform PEM -outform PEM -nocrypt -in private.pem -out private_pkcs8.pem'
    );
  }
  if (/ENCRYPTED PRIVATE KEY/.test(text)) {
    throw new FlowDecryptError('FLOWS_PRIVATE_KEY is passphrase-protected; use an unencrypted PKCS#8 key.');
  }
  const m = text.match(/-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/);
  if (!m) throw new FlowDecryptError('FLOWS_PRIVATE_KEY is missing or not a PKCS#8 PEM.');
  return b64ToBytes(m[1].replace(/\s+/g, ''));
}

let cachedKey = { pem: null, key: null };
async function getPrivateKey(pem) {
  if (cachedKey.pem === pem && cachedKey.key) return cachedKey.key;
  const key = await subtle().importKey('pkcs8', pemToDer(pem), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);
  cachedKey = { pem, key };
  return key;
}

/**
 * @param {{encrypted_flow_data:string, encrypted_aes_key:string, initial_vector:string}} body
 * @param {string} privatePem
 * @returns {Promise<{payload:Object, aesKey:CryptoKey, iv:Uint8Array}>}
 */
async function decryptRequest(body, privatePem) {
  if (!body || !body.encrypted_flow_data || !body.encrypted_aes_key || !body.initial_vector) {
    throw new FlowDecryptError('Missing encrypted_flow_data / encrypted_aes_key / initial_vector.');
  }
  try {
    const privateKey = await getPrivateKey(privatePem);
    const rawAes = await subtle().decrypt({ name: 'RSA-OAEP' }, privateKey, b64ToBytes(body.encrypted_aes_key));
    const aesKey = await subtle().importKey('raw', rawAes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
    const iv = b64ToBytes(body.initial_vector);
    const clear = await subtle().decrypt({ name: 'AES-GCM', iv, tagLength: 128 }, aesKey, b64ToBytes(body.encrypted_flow_data));
    return { payload: JSON.parse(new TextDecoder().decode(clear)), aesKey, iv };
  } catch (e) {
    if (e instanceof FlowDecryptError) throw e;
    throw new FlowDecryptError(`Could not decrypt request: ${e.message}`);
  }
}

/** @returns {Promise<string>} base64 text to return as the HTTP body */
async function encryptResponse(responseObj, aesKey, iv) {
  const flipped = new Uint8Array(iv.length);
  for (let i = 0; i < iv.length; i++) flipped[i] = iv[i] ^ 0xff;
  const cipher = await subtle().encrypt(
    { name: 'AES-GCM', iv: flipped, tagLength: 128 },
    aesKey,
    new TextEncoder().encode(JSON.stringify(responseObj))
  );
  return bytesToB64(new Uint8Array(cipher)); // Web Crypto already appends the tag
}

module.exports = { decryptRequest, encryptResponse, FlowDecryptError, b64ToBytes, bytesToB64 };
