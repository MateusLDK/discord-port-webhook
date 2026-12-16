// Verifica releases novas dos repos em repos.txt e posta no Discord.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const API = process.env.GITHUB_API_URL || 'https://api.github.com';
const TOKEN = process.env.GITHUB_TOKEN;
const WEBHOOK = process.env.DISCORD_WEBHOOK_URL;
const PRERELEASES = process.env.INCLUDE_PRERELEASES === 'true';
const SEND_LATEST = process.env.SEND_LATEST === 'true';
const NOTES_MAX = 1000;

const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

function parseRepo(line) {
  const name = line
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, '')
    .split(/[?#]/)[0].split('/').slice(0, 2).join('/')
    .replace(/\.git$/, '');
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[\w.-]+$/.test(name)) throw new Error(`linha inválida em repos.txt: "${line}"`);
  return name;
}

async function getReleases(repo) {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'release-watcher' };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const res = await fetch(`${API}/repos/${repo}/releases?per_page=30`, { headers });
  if (!res.ok) throw new Error(`GitHub respondeu ${res.status}${res.status === 404 ? ' (repo não existe ou é privado)' : ''}`);
  return (await res.json()).filter((r) => !r.draft);
}

function getTags(repo) {
  const out = execFileSync('git', ['ls-remote', '--tags', '--refs', `https://github.com/${repo}.git`], {
    encoding: 'utf8', timeout: 60_000, maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return out.split('\n').filter(Boolean).map((l) => l.split('\t')[1].replace('refs/tags/', ''));
}

async function post(embed) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(WEBHOOK, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ embeds: [embed], allowed_mentions: { parse: [] } }),
    });
    if (res.ok) return;
    if (res.status !== 429 || attempt === 5) throw new Error(`Discord respondeu ${res.status}`);
    const wait = Number(res.headers.get('retry-after')) || 2;
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

const releaseEmbed = (repo, r) => ({
  author: { name: repo, url: `https://github.com/${repo}` },
  title: cut(`${r.prerelease ? '[pré-release] ' : ''}${r.name || r.tag_name}`, 256),
  url: r.html_url,
  description: cut(r.body?.trim() || 'Sem notas de versão.', NOTES_MAX),
  color: r.prerelease ? 0xd29922 : 0x238636,
  footer: { text: cut(r.tag_name, 200) },
  timestamp: r.published_at,
});

const tagsEmbed = (repo, tags, label = 'Nova tag') => ({
  author: { name: repo, url: `https://github.com/${repo}` },
  title: tags.length === 1 ? cut(`${label}: ${tags[0]}`, 256) : `${tags.length} tags novas`,
  url: `https://github.com/${repo}/tags`,
  description: cut(tags.join('\n'), NOTES_MAX),
  color: 0x1f6feb,
});

// Envio manual: posta a última release (ou tag) mesmo que seja antiga.
async function sendLatest(repo, all, tags) {
  if (tags) {
    const last = [...tags].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
    if (last) await post(tagsEmbed(repo, [last], 'Última tag'));
    console.log(`${repo}: ${last ? `última tag enviada (${last})` : 'não tem releases nem tags'}`);
    return;
  }
  const byDate = [...all].sort((a, b) => new Date(b.published_at) - new Date(a.published_at));
  const last = byDate.find((r) => PRERELEASES || !r.prerelease) || byDate[0]; // só tem pré-release? manda ela
  await post(releaseEmbed(repo, last));
  console.log(`${repo}: última release enviada (${last.tag_name})`);
}

async function checkRepo(repo, state) {
  const key = repo.toLowerCase();
  const all = await getReleases(repo);
  const tags = all.length ? null : getTags(repo); // só usa tags se o repo não publica releases

  // Primeira vez: só marca o ponto de partida, sem postar o histórico.
  if (!state[key]) {
    state[key] = { since: new Date().toISOString(), seen: [], ...(tags && { tags }) };
    save(state);
    console.log(`${repo}: começou a ser acompanhado`);
    if (SEND_LATEST) await sendLatest(repo, all, tags);
    return;
  }

  const entry = state[key];
  if (tags) {
    const fresh = entry.tags ? tags.filter((t) => !entry.tags.includes(t)) : [];
    if (fresh.length) await post(tagsEmbed(repo, fresh));
    entry.tags = tags;
    save(state);
    console.log(`${repo}: ${fresh.length} tag(s) nova(s)`);
    if (SEND_LATEST && !fresh.length) await sendLatest(repo, all, tags);
    return;
  }

  const fresh = all
    .filter((r) => PRERELEASES || !r.prerelease)
    .filter((r) => new Date(r.published_at) > new Date(entry.since) && !entry.seen.includes(r.id))
    .sort((a, b) => new Date(a.published_at) - new Date(b.published_at));
  for (const r of fresh) {
    await post(releaseEmbed(repo, r));
    entry.seen.push(r.id);
    save(state); // salva a cada post para não repetir se algo falhar depois
  }
  console.log(`${repo}: ${fresh.length} release(s) nova(s)`);
  if (SEND_LATEST && !fresh.length) await sendLatest(repo, all, tags);
}

const save = (state) => writeFileSync('state.json', `${JSON.stringify(state, null, 2)}\n`);

if (!WEBHOOK) {
  console.error('Falta o secret DISCORD_WEBHOOK_URL.');
  process.exit(1);
}

if (process.env.SEND_TEST === 'true') {
  await post({ title: 'Teste do webhook', description: 'Está funcionando! As releases novas vão aparecer aqui.', color: 0x238636 });
  console.log('Mensagem de teste enviada.');
}

const state = JSON.parse(readFileSync('state.json', 'utf8'));
const lines = readFileSync('repos.txt', 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
if (!lines.length) console.log('repos.txt está vazio: nada para acompanhar ainda.');

let failed = false;
const listed = new Set();
for (const line of lines) {
  try {
    const repo = parseRepo(line);
    if (listed.has(repo.toLowerCase())) continue;
    listed.add(repo.toLowerCase());
    await checkRepo(repo, state);
  } catch (err) {
    failed = true;
    console.error(`ERRO em ${line}: ${err.message}`);
  }
}

// Esquece os repos que saíram da lista.
for (const key of Object.keys(state)) if (!listed.has(key)) delete state[key];
save(state);

if (failed) process.exitCode = 1;
