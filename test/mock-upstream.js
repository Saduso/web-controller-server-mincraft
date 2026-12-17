// Faux serveur d'API (Mojang / Paper / Fabric / Modrinth) pour tester le panel sans internet.
// Usage seul : node test/mock-upstream.js   (écoute sur le port 4100)
const http = require('http');
const crypto = require('crypto');
const archiver = require('archiver');

const sha = (alg, buf) => crypto.createHash(alg).update(buf).digest('hex');
const makeZip = (entries) => new Promise((resolve, reject) => {
  const z = archiver('zip');
  const chunks = [];
  z.on('data', (c) => chunks.push(c));
  z.on('end', () => resolve(Buffer.concat(chunks)));
  z.on('error', reject);
  for (const [name, content] of Object.entries(entries)) z.append(Buffer.from(content), { name });
  z.finalize();
});

async function start(port = 4100) {
  const BASE = `http://127.0.0.1:${port}`;
  const control = { rejectServerSide: false, last: {} };
  const big = (label) => Buffer.from(`${label}-`.repeat(20000));

  const files = {
    '/files/vanilla-1.21.1.jar': big('VANILLA-1.21.1'),
    '/files/paper-1.21.1-4.jar': big('PAPER-1.21.1-4'),
    '/files/fabric-1.21.1-0.16.5.jar': big('FABRIC-0.16.5'),
    '/files/fabric-1.21.1-0.16.0.jar': big('FABRIC-0.16.0'),
    '/cdn/lithium-0.13.0.jar': Buffer.from('PK-lithium-fake-jar'),
    '/cdn/fabric-api-0.100.jar': Buffer.from('PK-fabric-api-fake-jar'),
    '/cdn/lithium-0.14.0.jar': Buffer.from('PK-lithium-NEW-fake-jar'),
  };
  files['/net/minecraftforge/forge/1.21.1-52.0.0/forge-1.21.1-52.0.0-installer.jar'] = Buffer.from('PK-forge-installer');
  files['/net/minecraftforge/forge/1.21.1-52.1.0/forge-1.21.1-52.1.0-installer.jar'] = Buffer.from('PK-forge-installer');
  files['/net/neoforged/neoforge/21.1.79/neoforge-21.1.79-installer.jar'] = Buffer.from('PK-neoforge-installer');
  files['/net/neoforged/neoforge/21.1.80/neoforge-21.1.80-installer.jar'] = Buffer.from('PK-neoforge-installer');
  files['/cdn/lithium-0.13.0.jar'] = Buffer.concat([Buffer.from('PK'), files['/cdn/lithium-0.13.0.jar']]);

  const fileEntry = (p, filename) => ({
    url: BASE + p, filename, primary: true, size: files[p].length,
    hashes: { sha1: sha('sha1', files[p]), sha512: sha('sha512', files[p]) },
  });

  // modpack de test
  const packFileBuf = files['/cdn/lithium-0.13.0.jar'];
  const index = {
    formatVersion: 1, game: 'minecraft', versionId: '1.0', name: 'My Pack',
    dependencies: { minecraft: '1.21.1', 'fabric-loader': '0.16.0' },
    files: [
      { path: 'mods/lithium-pack.jar', hashes: { sha1: sha('sha1', packFileBuf), sha512: sha('sha512', packFileBuf) }, env: { client: 'required', server: 'required' }, downloads: [BASE + '/cdn/lithium-0.13.0.jar'], fileSize: packFileBuf.length },
      { path: 'mods/clientonly.jar', hashes: { sha1: sha('sha1', packFileBuf), sha512: sha('sha512', packFileBuf) }, env: { client: 'required', server: 'unsupported' }, downloads: [BASE + '/cdn/lithium-0.13.0.jar'], fileSize: packFileBuf.length },
    ],
  };
  const mrpack = await makeZip({
    'modrinth.index.json': JSON.stringify(index),
    'overrides/config/pack.toml': 'a=1',
    'overrides/server.properties': 'motd=FROM-PACK',
    'server-overrides/config/server-only.txt': 'srv',
    'client-overrides/options.txt': 'client',
  });
  files['/cdn/mypack-1.0.mrpack'] = mrpack;

  const lithiumVersion = (num, p, fname) => ({
    id: `VER-${num}`, project_id: 'LITHIUM1', version_number: num, version_type: 'release',
    files: [fileEntry(p, fname)], dependencies: [{ project_id: 'FABRICAPI', dependency_type: 'required' }, { project_id: 'OPTIONAL1', dependency_type: 'optional' }],
  });
  const routes = {
    '/mojang/manifest.json': () => ({
      latest: { release: '1.21.1', snapshot: '24w40a' },
      versions: [
        { id: '24w40a', type: 'snapshot', url: `${BASE}/mojang/24w40a.json`, releaseTime: '2024-10-01T00:00:00Z' },
        { id: '1.21.1', type: 'release', url: `${BASE}/mojang/1.21.1.json`, releaseTime: '2024-08-08T00:00:00Z' },
        { id: '1.20.4', type: 'release', url: `${BASE}/mojang/1.20.4.json`, releaseTime: '2023-12-07T00:00:00Z' },
        { id: 'b1.7.3', type: 'old_beta', url: `${BASE}/mojang/b1.7.3.json`, releaseTime: '2011-07-08T00:00:00Z' },
      ],
    }),
    '/mojang/1.21.1.json': () => ({ downloads: { server: { url: BASE + '/files/vanilla-1.21.1.jar', sha1: sha('sha1', files['/files/vanilla-1.21.1.jar']) } }, javaVersion: { majorVersion: 21 } }),
    '/mojang/1.20.4.json': () => ({ downloads: {}, javaVersion: { majorVersion: 17 } }),
    '/paper/projects/paper': () => ({ versions: { 1.20: ['1.20.6', '1.20.4'], 1.21: ['1.21.1', '1.21', '1.21.1-rc1'] } }),
    '/paper/projects/paper/versions/1.21.1/builds': () => [
      { id: 5, channel: 'EXPERIMENTAL', downloads: { 'server:default': { url: BASE + '/files/paper-1.21.1-4.jar' } } },
      { id: 4, channel: 'STABLE', downloads: { 'server:default': { url: BASE + '/files/paper-1.21.1-4.jar' } } },
    ],
    '/paper/projects/paper/versions/1.20.6/builds': () => [{ id: 1, channel: 'EXPERIMENTAL', downloads: {} }],
    '/fabric/versions/game': () => [{ version: '24w40a', stable: false }, { version: '1.21.1', stable: true }],
    '/fabric/versions/loader/1.21.1': () => [{ loader: { version: '0.16.5', stable: true } }, { loader: { version: '0.16.0', stable: true } }],
    '/fabric/versions/installer': () => [{ version: '1.0.1', stable: true }],
    '/fabric/versions/loader/1.21.1/0.16.5/1.0.1/server/jar': () => ({ raw: files['/files/fabric-1.21.1-0.16.5.jar'] }),
    '/fabric/versions/loader/1.21.1/0.16.0/1.0.1/server/jar': () => ({ raw: files['/files/fabric-1.21.1-0.16.0.jar'] }),
    '/forge/promotions.json': () => ({ promos: { '1.21.1-recommended': '52.0.0', '1.21.1-latest': '52.1.0', '1.20.1-recommended': '47.2.0' } }),
    '/neoforge/maven-metadata.xml': () => '<metadata><versioning><versions><version>26.1.0.0-alpha.1+snapshot-1</version><version>26.1.0.0</version><version>21.0.100</version><version>21.1.79</version><version>21.1.80</version><version>20.4.237</version><version>47.1.84</version></versions></versioning></metadata>',
    '/modrinth/project/LITHIUM1': () => ({ title: 'Lithium', icon_url: 'https://cdn.modrinth.com/x.png' }),
    '/modrinth/project/FABRICAPI': () => ({ title: 'Fabric API', icon_url: null }),
    '/modrinth/project/LITHIUM1/version': () => [lithiumVersion(control.lithiumNew ? '0.14.0' : '0.13.0', control.lithiumNew ? '/cdn/lithium-0.14.0.jar' : '/cdn/lithium-0.13.0.jar', control.lithiumNew ? 'lithium-fabric-0.14.0.jar' : 'lithium-fabric-0.13.0+mc1.21.1.jar')],
    '/modrinth/project/FABRICAPI/version': () => [{ id: 'VER-API', project_id: 'FABRICAPI', version_number: '0.100', version_type: 'release', files: [fileEntry('/cdn/fabric-api-0.100.jar', 'fabric-api-0.100.jar')], dependencies: [] }],
    '/modrinth/project/PACK0001/version': () => [{ id: 'PV1', project_id: 'PACK0001', version_number: '1.0', version_type: 'release', files: [fileEntry('/cdn/mypack-1.0.mrpack', 'mypack-1.0.mrpack')], dependencies: [] }],
  };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, BASE);
    const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
    if (u.pathname === '/__control') {
      for (const [k, v] of u.searchParams) control[k] = v === '1';
      return send(200, control);
    }
    if (u.pathname === '/__last') return send(200, control.last);
    if (u.pathname.startsWith('/profiles/')) {
      const name = decodeURIComponent(u.pathname.slice('/profiles/'.length));
      return send(200, { id: crypto.createHash('md5').update(name).digest('hex'), name });
    }
    if (files[u.pathname]) return send(200, files[u.pathname], 'application/octet-stream');
    if (u.pathname === '/modrinth/search') {
      const facets = JSON.parse(u.searchParams.get('facets') || '[]');
      control.last = { query: u.searchParams.get('query'), facets, url: req.url };
      if (control.rejectServerSide && JSON.stringify(facets).includes('server_side')) return send(400, { error: 'invalid facet' });
      const isPack = JSON.stringify(facets).includes('project_type:modpack');
      const hits = isPack
        ? [{ project_id: 'PACK0001', slug: 'mypack', title: 'My Pack', description: 'Un pack', icon_url: null, downloads: 10, author: 'bob', display_categories: ['fabric'] }]
        : [{ project_id: 'LITHIUM1', slug: 'lithium', title: 'Lithium', description: 'Optimisation', icon_url: null, downloads: 999, author: 'jellysquid', display_categories: ['optimization'] },
          { project_id: 'FABRICAPI', slug: 'fabric-api', title: 'Fabric API', description: 'Lib', icon_url: null, downloads: 5000, author: 'fabric', display_categories: ['library'] }];
      return send(200, { hits, total_hits: hits.length, offset: 0, limit: 20 });
    }
    const m = u.pathname.match(/^\/modrinth\/version\/(.+)$/);
    if (m) {
      const all = [lithiumVersion('0.13.0', '/cdn/lithium-0.13.0.jar', 'lithium-fabric-0.13.0+mc1.21.1.jar'), { id: 'VER-API', project_id: 'FABRICAPI', version_number: '0.100', version_type: 'release', files: [fileEntry('/cdn/fabric-api-0.100.jar', 'fabric-api-0.100.jar')], dependencies: [] }];
      const v = all.find((x) => x.id === m[1]);
      return v ? send(200, v) : send(404, { error: 'not found' });
    }
    const r = routes[u.pathname];
    if (!r) return send(404, { error: 'not found', path: u.pathname });
    const out = r();
    if (out && out.raw) return send(200, out.raw, 'application/java-archive');
    return send(200, out);
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  return { server, BASE, files, index, close: () => new Promise((r) => server.close(r)) };
}

module.exports = { start, makeZip, sha };
if (require.main === module) start().then((m) => console.log('Mock upstream sur', m.BASE));
