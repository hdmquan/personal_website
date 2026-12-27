const LADDER_DB_CRYPTO = {
    key: "PKyvH5UvD7vTGuv7DfMBj2mnJw7Gwr7YoK8HDlyDz_A",
    salt: "02cf3d3425ec9e78f3ced5e9c2463ba5",
    iterations: 200000,
    cipher: 'aes-256-cbc',
    kdf: 'pbkdf2-sha256',
    format: 'gzip-then-encrypt',
    encryptedFile: 'graph.db.gz.enc',
    plainSha256: "080f57a02772972fd19b9141055f4f25ca5b5703a63614dc75a777bd74ef6436",
    encryptedSha256: "d434d75c0877b23b471e760aeebcec31dc2b7c5ec2613874fe1bb492064bdedc",
    nodesAtSnapshot: 23979,
    edgesAtSnapshot: 33837,
    snapshotIso: "2026-12-28T09:57:11+1100"
};

module.exports = { LADDER_DB_CRYPTO };
