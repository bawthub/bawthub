const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const { join } = require('node:path');

const repo = 'bawthub/bawthub';
const api = `https://api.github.com/repos/${repo}`;
const download = `https://github.com/${repo}/releases/download`;
const services = {
  frontend: ['Web UI', 'TENANT_FRONTEND_IMAGE_REF'],
  app: ['BawtHub API', 'APP_IMAGE_REF'],
  postgres: ['PostgreSQL'],
  redis: ['Redis'],
  'agent-bridge': ['Agent bridge', 'AGENT_BRIDGE_IMAGE_REF'],
  workspace: ['Bot workspace', 'AGENT_BRIDGE_IMAGE_REF'],
  'ops-reconciler': ['Background operations', 'APP_IMAGE_REF'],
  embed: ['Embeddings', 'EMBED_IMAGE'],
  'local-model-bridge': ['Embeddings', 'EMBED_IMAGE'],
  'voice-backend': ['Voice API', 'VOICE_BACKEND_IMAGE_REF'],
  'pocket-tts': ['Speech playback', 'POCKET_IMAGE_REF'],
  'cpu-stt': ['Speech recognition', 'CPU_STT_IMAGE_REF'],
  'playwright-mcp': ['Browser automation', 'PLAYWRIGHT_MCP_IMAGE_REF'],
  crawl4ai: ['Web crawler', 'CRAWL4AI_IMAGE_REF'],
};
const sha = /^[a-f0-9]{40}$/;
const digest = /@sha256:([a-f0-9]{64})$/;
const imageRef = /^(?:sha256:[a-f0-9]{64}|[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:@sha256:[a-f0-9]{64})?)$/;
const shortHash = id => id.slice(0, 12);

function read(file) {
  try { return readFileSync(file, 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') throw err; return ''; }
}

function settings(text) {
  const pairs = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) pairs.set(match[1], match[2].replace(/^(['"])(.*)\1$/, '$2'));
  }
  return pairs;
}

async function get(url, signal, headers) {
  const response = await fetch(url, { signal, headers });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response;
}

// The latest public BawtHub release: its version, the source revision its
// installer applies (release.txt) and that revision's image pins.
async function checkRelease(checkStack) {
  const signal = AbortSignal.timeout(5000);
  let version;
  try {
    const { tag_name: tag, assets } = await (await get(`${api}/releases/latest`, signal)).json();
    version = /^v(\d{1,6}\.\d{1,6}\.\d{1,6})$/.exec(tag)?.[1];
    if (!version) throw new Error('no stable release tag');
    if (!assets?.some(a => a.name === 'release.txt' && a.browser_download_url === `${download}/${tag}/release.txt`)) {
      throw new Error('release metadata unavailable');
    }
    if (!checkStack) return { version };
    const commit = settings(await (await get(`${download}/${tag}/release.txt`, signal)).text()).get('SOURCE_COMMIT');
    if (!sha.test(commit ?? '')) throw new Error('invalid release source revision');
    // The tag's tree has blank pins; the source revision it installs carries them.
    const url = `https://raw.githubusercontent.com/${repo}/${commit}/deploy/tenant.env.example`;
    const pins = settings(await (await get(url, signal)).text());
    if (!digest.test(pins.get('APP_IMAGE_REF') ?? '')) throw new Error('image pins unavailable');
    return { version, commit, pins };
  } catch {
    return { version };
  }
}

function inspect(shell, root, manifest, context) {
  const argv = [shell, '--dir', root, '--manifest', manifest];
  if (context) argv.push('--context', context);
  argv.push('_version-inventory');
  const { status, stdout, stderr } = spawnSync('bash', argv, { encoding: 'utf8', timeout: 5000 });
  if (status !== 0) {
    // Show the scoped CLI error, not arbitrary daemon/bootstrap output.
    const reason = stderr?.split('\n').find(line => line.startsWith('bh: '))?.slice(4);
    return { error: reason || 'Docker unavailable or inspection timed out' };
  }
  try {
    const rows = stdout.trim() ? stdout.trim().split('\n').map(line => JSON.parse(line)) : [];
    return { rows };
  } catch {
    return { error: 'Docker did not return a readable service inventory' };
  }
}

function formatImage(ref, id) {
  const pin = digest.exec(ref)?.[1];
  if (pin) return `sha256:${shortHash(pin)}`;
  const build = /^sha256:([a-f0-9]{64})$/.exec(id)?.[1];
  if (!imageRef.test(ref) || ref.startsWith('sha256:') || /^[a-f0-9]{12,64}$/.test(ref)) return build ? `image ${shortHash(build)}` : 'Unknown';
  return build ? `${ref} (${shortHash(build)})` : ref;
}

function imageStatus(ref, key, configured, known, latest, offline) {
  const current = digest.exec(ref)?.[1];
  if (!key) return 'Not tracked by BawtHub releases';
  if (configured.get('IMAGE_SOURCE') === 'local') return 'Local build';
  const config = configured.get(key);
  if (!current) return 'Installed digest unknown';
  if (offline || !latest) return offline ? 'Not checked (offline)' : 'Update check unavailable';
  const want = latest.get(key);
  const next = want && digest.exec(want)?.[1];
  if (!next) return 'No published pin';
  if (current === next) return 'Up to date';
  const label = `sha256:${shortHash(next)}`;
  if (!config) return 'No managed pin configured';
  if (config === want) return `Pending apply → ${label}`;
  if (!known.has(`${key}=${config}`)) return `Custom pin (release: ${label})`;
  return `Update available → ${label}`;
}

async function main() {
  const [shell, root, manifest, context, flag] = process.argv.slice(2);
  const offline = flag === '--offline';
  const installed = existsSync(manifest);
  const releaseCheck = offline ? Promise.resolve({}) : checkRelease(installed);
  const inventory = installed ? inspect(shell, root, manifest, context) : {};
  const latest = await releaseCheck;
  const updateUnknown = offline ? 'Not checked (offline)' : 'Update check unavailable';

  console.log('BawtHub versions');
  const row = (name, version, status) => console.log(`  ${name.padEnd(24)} ${version.padEnd(26)} ${status}`);
  if (!installed) {
    console.log(`\nNo BawtHub install at ${root}.`);
    return;
  }
  // The source marker belongs to the root, not to every manifest in that root.
  const installedCommit = manifest === join(root, 'deploy', 'tenant.env')
    ? settings(read(join(root, '.bawthub-release'))).get('SOURCE_COMMIT') : undefined;
  const source = sha.test(installedCommit ?? '') ? shortHash(installedCommit) : 'Unknown';
  const sourceStatus = !latest.commit ? updateUnknown : installedCommit === latest.commit ? `Up to date (v${latest.version})`
    : `Update available → v${latest.version} (bh update)`;
  row('Stack files', source, sourceStatus);
  console.log(`\nTenant: ${manifest}`);
  if (inventory.error) {
    console.log(`Service versions unavailable: ${inventory.error}.`);
    return;
  }
  if (!inventory.rows.length) {
    console.log('No service containers installed.');
    return;
  }
  const configured = settings(read(manifest));
  const known = new Set(Array.from(settings(read(join(__dirname, 'tenant.env.example'))), ([key, pin]) => `${key}=${pin}`));
  console.log('\n  Component                Installed                  Release status');
  for (const [service, ref, id] of inventory.rows.sort(([a], [b]) => a.localeCompare(b))) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(service) || typeof ref !== 'string') continue;
    const [label, key] = /^house-h\d+$/.test(service) ? [`Workspace ${service.slice(6)}`, 'AGENT_BRIDGE_IMAGE_REF'] :
      (Object.hasOwn(services, service) ? services[service] : [service]);
    row(label, formatImage(ref, id), imageStatus(ref, key, configured, known, latest.pins, offline));
  }
}

main().catch(err => {
  console.error(`bh: ${err.message}`);
  process.exitCode = 1;
});
