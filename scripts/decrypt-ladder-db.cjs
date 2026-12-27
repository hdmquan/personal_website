const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { LADDER_DB_CRYPTO } = require('./ladder-crypto-keys.cjs');

function decryptLadderDb(encPath, outPath) {
    const encBuf = fs.readFileSync(encPath);
    const derived = crypto.pbkdf2Sync(
        Buffer.from(LADDER_DB_CRYPTO.key, 'utf8'),
        Buffer.from(LADDER_DB_CRYPTO.salt, 'hex'),
        LADDER_DB_CRYPTO.iterations,
        48,
        'sha256'
    );
    const key = derived.subarray(0, 32);
    const iv = derived.subarray(32, 48);
    const decipher = crypto.createDecipheriv(LADDER_DB_CRYPTO.cipher, key, iv);
    const gzBuf = Buffer.concat([decipher.update(encBuf), decipher.final()]);
    const dbBuf = zlib.gunzipSync(gzBuf);
    const digest = crypto.createHash('sha256').update(dbBuf).digest('hex');
    if (digest !== LADDER_DB_CRYPTO.plainSha256) {
        throw new Error(`SHA-256 mismatch: got ${digest}, expected ${LADDER_DB_CRYPTO.plainSha256}`);
    }
    fs.writeFileSync(outPath, dbBuf);
    return { outPath, bytes: dbBuf.length, sha256: digest };
}

module.exports = { decryptLadderDb };

if (require.main === module) {
    const encArg = process.argv[2];
    if (!encArg) {
        console.error('Usage: node scripts/decrypt-ladder-db.cjs <path-to-graph.db.gz.enc> [output-graph.db]');
        process.exit(2);
    }
    const outArg = process.argv[3] || path.resolve(process.cwd(), 'graph.db');
    const res = decryptLadderDb(path.resolve(encArg), path.resolve(outArg));
    console.log(`Decrypted OK: ${res.outPath} (${res.bytes} bytes, sha256=${res.sha256})`);
}
