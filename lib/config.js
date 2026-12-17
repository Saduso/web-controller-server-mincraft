const path = require('path');
const e = process.env;
const list = (v, d) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : d);

const cfg = {
  simulate: e.SIMULATE === '1',
  simulateInstalls: e.SIMULATE === '1' && e.SIMULATE_INSTALLS !== '0',
  port: parseInt(e.PORT || '3000', 10),
  password: e.ADMIN_PASSWORD || 'changeme',
  serverDir: path.resolve(e.SERVER_DIR || './minecraft'),
  jar: e.SERVER_JAR || 'server.jar',
  javaBin: e.JAVA_BIN || 'java',
  javaArgs: (e.JAVA_ARGS || '-Xms1G -Xmx2G').split(' ').filter(Boolean),
  backupDir: path.resolve(e.BACKUP_DIR || './backups'),
  publicAddress: e.PUBLIC_ADDRESS || '',
  maxUploadBytes: parseInt(e.MAX_UPLOAD_MB || '2048', 10) * 1024 * 1024,
  maxExtractBytes: parseInt(e.MAX_EXTRACT_GB || '20', 10) * 1024 ** 3,
  // Les API de Paper et Modrinth demandent un User-Agent qui s'identifie : mets ton email ou une URL dans CONTACT
  contact: e.CONTACT || 'self-hosted',
  // Hôtes autorisés pour télécharger les fichiers de mods / modpacks
  downloadHosts: list(e.DOWNLOAD_HOSTS, ['cdn.modrinth.com', 'github.com', 'raw.githubusercontent.com', 'gitlab.com']),
  api: {
    mojang: e.MOJANG_MANIFEST_URL || 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
    mojangProfiles: e.MOJANG_PROFILES_API || 'https://api.mojang.com/users/profiles/minecraft',
    paper: e.PAPER_API || 'https://fill.papermc.io/v3',
    fabric: e.FABRIC_META || 'https://meta.fabricmc.net/v2',
    forgePromotions: e.FORGE_PROMOTIONS_URL || 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
    forgeMaven: e.FORGE_MAVEN || 'https://maven.minecraftforge.net',
    neoforgeMaven: e.NEOFORGE_MAVEN || 'https://maven.neoforged.net/releases',
    neoforgeMetadata: e.NEOFORGE_METADATA_URL || 'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml',
    modrinth: e.MODRINTH_API || 'https://api.modrinth.com/v2',
  },
};
cfg.userAgent = `mc-panel/0.2 (${cfg.contact})`;

module.exports = cfg;
