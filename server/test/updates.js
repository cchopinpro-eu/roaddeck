'use strict';
// Tests de la détection des mises à jour (server/updates.js), sans réseau : réponses de l'API GitHub simulées.
// Usage : node test/updates.js
const fs = require('fs');
const os = require('os');
const path = require('path');
const { UpdateChecker, parseVersion, compareVersions, latestTag, setupAsset, setupInstaller, isAllowedDownloadUrl, localCommit, INTERVAL_MS } = require('../updates');

let fails = 0;
const ok = (cond, msg) => { console.log(`${cond ? 'OK   ' : 'ECHEC'} ${msg}`); if (!cond) fails++; };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'roaddeck-updates-'));

// Faux GitHub : table chemin -> réponse (ou Error = panne réseau), journal des appels
function fakeGitHub(routes) {
  const calls = [];
  const fetch = async (p) => {
    calls.push(p);
    const key = Object.keys(routes).find((k) => p.startsWith(k));
    const r = key ? routes[key] : { status: 404, json: { message: 'Not Found' } };
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r(p) : r;
  };
  return { fetch, calls };
}
const release = (tag, extra = {}) => ({ status: 200, json: { tag_name: tag, name: `RoadDeck ${tag.replace(/^v/, '')}`, html_url: `https://github.com/cchopinpro-eu/roaddeck/releases/tag/${tag}`, published_at: '2026-12-06T22:46:49Z', ...extra } });
const NOT_FOUND = { status: 404, json: { message: 'Not Found' } };
const REL = '/repos/cchopinpro-eu/roaddeck/releases/latest';
const TAGS = '/repos/cchopinpro-eu/roaddeck/tags';
const CMP = '/repos/cchopinpro-eu/roaddeck/compare/';

(async () => {
  // --- comparaison de versions
  ok(compareVersions('1.2.0', '1.2.0') === 0 && compareVersions('v1.2.0', '1.2.0') === 0, 'même version, avec ou sans « v »');
  ok(compareVersions('1.3.0', '1.2.9') === 1 && compareVersions('1.2.10', '1.2.9') === 1 && compareVersions('2.0.0', '1.99.99') === 1, 'comparaison numérique (pas alphabétique)');
  ok(compareVersions('1.2', '1.2.0') === 0 && compareVersions('1.2.1', '1.2') === 1, 'versions courtes complétées par des zéros');
  ok(compareVersions('1.3.0-beta.1', '1.3.0') === -1 && compareVersions('1.3.0', '1.3.0-rc.1') === 1, 'préversion plus ancienne que la version finale');
  ok(compareVersions('1.3.0-beta.2', '1.3.0-beta.10') === -1 && compareVersions('1.3.0-alpha', '1.3.0-beta') === -1 && compareVersions('1.3.0-1', '1.3.0-alpha') === -1, 'ordre des préversions (semver)');
  ok(compareVersions('1.2.0+abc', '1.2.0') === 0, 'métadonnées de build ignorées');
  ok(compareVersions('nimporte', '1.2.0') === null && parseVersion('') === null && parseVersion('v1.x') === null, 'version illisible : null');
  ok(latestTag([{ name: 'v1.0.0' }, { name: 'v1.10.0' }, { name: 'v1.9.3' }, { name: 'essai' }, { name: 'v2.0.0-beta' }]) === 'v2.0.0-beta', 'plus haute étiquette (préversions comprises, autres étiquettes ignorées)');
  ok(latestTag([{ name: 'essai' }]) === null && latestTag(null) === null && latestTag([]) === null, 'aucune étiquette de version : null');

  // --- commit local
  const pkg = path.join(TMP, 'paquet');
  fs.mkdirSync(pkg);
  fs.writeFileSync(path.join(pkg, 'VERSION.txt'), '1.2.0 (9b9a2ab)\r\n');
  ok(localCommit(pkg) === '9b9a2ab', 'commit lu dans VERSION.txt du paquet');
  const repo = path.join(TMP, 'depot');
  fs.mkdirSync(path.join(repo, '.git', 'refs', 'heads'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(repo, '.git', 'packed-refs'), '# pack-refs with: peeled\n' + 'a'.repeat(40) + ' refs/heads/main\n');
  ok(localCommit(repo) === 'a'.repeat(40), 'commit lu dans packed-refs d\'un dépôt git');
  fs.writeFileSync(path.join(repo, '.git', 'refs', 'heads', 'main'), 'b'.repeat(40) + '\n');
  ok(localCommit(repo) === 'b'.repeat(40), 'commit lu dans refs/heads');
  ok(localCommit(path.join(TMP, 'absent')) === null, 'ni paquet ni dépôt : null');

  // --- release plus récente
  let t = 1_000_000_000_000;
  const now = () => t;
  let gh = fakeGitHub({ [REL]: release('v1.3.0') });
  const logs = [];
  let u = new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now, log: (x) => logs.push(x) });
  let s = await u.check();
  ok(s.available && s.latest === '1.3.0' && s.source === 'release' && /releases\/tag\/v1\.3\.0$/.test(s.url), `release 1.3.0 > 1.2.0 : mise à jour signalée (${s.url})`);
  ok(logs.length === 1 && /1\.3\.0 disponible/.test(logs[0]), 'une ligne dans le journal du serveur');
  ok(s.download === null, 'release sans installeur : pas de lien direct (bandeau : lien vers la release)');
  await u.check();
  ok(gh.calls.length === 1, 'deuxième vérification avant 6 h : pas de nouvelle requête');
  t += INTERVAL_MS - 1000;
  await u.check();
  ok(gh.calls.length === 1, 'toujours rien juste avant l\'échéance');
  t += 2000;
  await u.check();
  ok(gh.calls.length === 2, 'nouvelle requête après 6 h');
  ok(logs.length === 1, 'même version : pas annoncée deux fois');
  await u.check({ force: true });
  ok(gh.calls.length === 2, '« Vérifier maintenant » moins d\'une minute après : rien');
  t += 61_000;
  await u.check({ force: true });
  ok(gh.calls.length === 3, '« Vérifier maintenant » après une minute : requête');

  // --- même version, version plus ancienne, préversion locale
  gh = fakeGitHub({ [REL]: release('v1.2.0') });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now }).check();
  ok(!s.available && s.latest === '1.2.0', 'release identique : rien à signaler');
  s = await new UpdateChecker({ current: '1.3.0', fetch: gh.fetch, now }).check();
  ok(!s.available, 'version locale plus récente (développement) : rien à signaler');
  s = await new UpdateChecker({ current: '1.2.0-beta.1', fetch: gh.fetch, now }).check();
  ok(s.available, 'préversion locale 1.2.0-beta.1 : la 1.2.0 finale est signalée');

  // --- requêtes simultanées : une seule requête
  gh = fakeGitHub({ [REL]: release('v1.3.0') });
  u = new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now });
  await Promise.all([u.check(), u.check(), u.check()]);
  ok(gh.calls.length === 1, 'vérifications simultanées : une seule requête');

  // --- erreurs réseau silencieuses, dernier résultat gardé
  let down = false;
  gh = fakeGitHub({ [REL]: () => { if (down) throw new Error('getaddrinfo ENOTFOUND api.github.com'); return release('v1.3.0'); } });
  u = new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now });
  await u.check();
  down = true;
  t += INTERVAL_MS + 1;
  let threw = false;
  try { s = await u.check(); } catch { threw = true; }
  ok(!threw && s.available && s.latest === '1.3.0' && /ENOTFOUND/.test(s.error), 'panne réseau : pas d\'exception, dernier résultat gardé, erreur notée');
  const n = gh.calls.length;
  await u.check();
  ok(gh.calls.length === n, 'après une panne : pas de nouvel essai avant 6 h');
  gh = fakeGitHub({ [REL]: { status: 403, json: { message: 'API rate limit exceeded' } } });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now }).check();
  ok(!s.available && /403/.test(s.error), 'limite de l\'API atteinte (403) : silencieux, rien signalé');
  gh = fakeGitHub({ [REL]: { status: 200, json: null } });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now }).check();
  ok(!s.available && s.error, 'réponse illisible : silencieux');

  // --- sans release : étiquettes, puis commits de main
  gh = fakeGitHub({ [REL]: NOT_FOUND, [TAGS]: { status: 200, json: [{ name: 'v1.1.0' }, { name: 'v1.4.0' }, { name: 'brouillon' }] } });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now }).check();
  ok(s.available && s.source === 'tag' && s.latest === '1.4.0' && /tree\/v1\.4\.0$/.test(s.url), `aucune release : plus haute étiquette v1.4.0 (${s.url})`);
  gh = fakeGitHub({ [REL]: NOT_FOUND, [TAGS]: { status: 200, json: [] }, [CMP]: (p) => ({ status: 200, json: { status: 'behind', ahead_by: p.includes('/compare/9b9a2ab...main') ? 3 : 0 } }) });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now, commit: '9b9a2ab' }).check();
  ok(s.available && s.source === 'commit' && s.ahead === 3 && /commits\/main$/.test(s.url), 'ni release ni étiquette : 3 nouveaux commits sur main');
  gh = fakeGitHub({ [REL]: NOT_FOUND, [TAGS]: { status: 200, json: [] }, [CMP]: { status: 200, json: { status: 'identical', ahead_by: 0 } } });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now, commit: '9b9a2ab' }).check();
  ok(!s.available && s.source === 'commit', 'main identique au commit local : rien à signaler');
  gh = fakeGitHub({ [REL]: NOT_FOUND, [TAGS]: { status: 200, json: [] }, [CMP]: NOT_FOUND });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now, commit: 'c'.repeat(40) }).check();
  ok(!s.available && s.source === 'none' && !s.error, 'commit local inconnu de GitHub (développement) : rien, sans erreur');
  gh = fakeGitHub({ [REL]: NOT_FOUND, [TAGS]: { status: 200, json: [] } });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now }).check();
  ok(!s.available && s.source === 'none' && !s.error && gh.calls.length === 2, 'ni release, ni étiquette, ni commit local : rien, sans erreur');
  gh = fakeGitHub({ [REL]: NOT_FOUND });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now }).check();
  ok(!s.available && s.source === 'none', 'dépôt sans release ni étiquette (404 partout) : rien');

  // --- désactivé
  gh = fakeGitHub({ [REL]: release('v9.0.0') });
  let on = false;
  u = new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now, enabled: () => on });
  s = await u.check({ force: true });
  ok(!s.enabled && !s.available && gh.calls.length === 0, 'vérification désactivée : aucune requête');
  on = true;
  s = await u.check();
  ok(s.available && gh.calls.length === 1, 'réactivée : vérification');
  on = false;
  ok(!u.status().available, 'désactivée après coup : plus de bandeau');

  // --- cache disque : un redémarrage ne refait pas la requête avant 6 h
  const cache = path.join(TMP, 'data', 'update-check.json');
  gh = fakeGitHub({ [REL]: release('v1.3.0') });
  await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now, cacheFile: cache }).check();
  ok(fs.existsSync(cache), 'cache écrit (data/update-check.json)');
  const gh2 = fakeGitHub({ [REL]: release('v1.4.0') });
  u = new UpdateChecker({ current: '1.2.0', fetch: gh2.fetch, now, cacheFile: cache });
  s = await u.check();
  ok(gh2.calls.length === 0 && s.available && s.latest === '1.3.0', 'redémarrage avant 6 h : résultat du cache, pas de requête');
  s = new UpdateChecker({ current: '1.3.0', fetch: gh2.fetch, now, cacheFile: cache }).status();
  ok(!s.available, 'mise à jour installée (version locale 1.3.0) : le cache ne la signale plus');
  t += INTERVAL_MS + 1;
  s = await u.check();
  ok(gh2.calls.length === 1 && s.latest === '1.4.0', 'cache périmé : nouvelle requête');
  fs.writeFileSync(cache, '{ illisible');
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh2.fetch, now, cacheFile: cache }).check();
  ok(s.latest === '1.4.0', 'cache illisible : ignoré');
  fs.writeFileSync(cache, JSON.stringify({ repo: 'autre/depot', checkedAt: t, latest: { source: 'release', version: '9.9.9', tag: 'v9.9.9' } }));
  ok(!new UpdateChecker({ current: '1.2.0', fetch: gh2.fetch, now, cacheFile: cache }).status().available, 'cache d\'un autre dépôt : ignoré');

  // --- installeur joint à la release : lien direct dans le bandeau
  const dl = (name) => ({ name, browser_download_url: `https://github.com/cchopinpro-eu/roaddeck/releases/download/v1.3.0/${name}` });
  ok(/RoadDeck-Setup-1\.3\.0\.exe$/.test(setupAsset([dl('RoadDeck-1.3.0-win64.zip'), dl('RoadDeck-Setup.exe'), dl('RoadDeck-Setup-1.3.0.exe')], '1.3.0')), 'installeur de la version préféré');
  ok(/\/RoadDeck-Setup\.exe$/.test(setupAsset([dl('RoadDeck-1.3.0-win64.zip'), dl('RoadDeck-Setup.exe')], '1.3.0')), 'sinon la copie au nom fixe');
  ok(setupAsset([dl('RoadDeck-1.3.0-win64.zip'), dl('RoadDeck-Setup-1.3.0.exe.sha256')], '1.3.0') === null && setupAsset(null) === null, 'zip et .sha256 seuls : pas d\'installeur');
  ok(setupAsset([{ name: 'RoadDeck-Setup.exe', browser_download_url: 'http://exemple.invalid/RoadDeck-Setup.exe' }]) === null, 'lien non https : ignoré');
  gh = fakeGitHub({ [REL]: release('v1.3.0', { assets: [dl('RoadDeck-1.3.0-win64.zip'), dl('RoadDeck-Setup-1.3.0.exe'), dl('RoadDeck-Setup.exe')] }) });
  s = await new UpdateChecker({ current: '1.2.0', fetch: gh.fetch, now }).check();
  ok(s.available && /releases\/download\/v1\.3\.0\/RoadDeck-Setup-1\.3\.0\.exe$/.test(s.download), `release avec installeur : lien direct (${s.download})`);

  // --- installation automatique : installeur de la version + .sha256, adresses de la release seulement
  const D = 'https://github.com/cchopinpro-eu/roaddeck/releases/download/v1.4.1/';
  ok(isAllowedDownloadUrl(D + 'RoadDeck-Setup-1.4.1.exe'), 'adresse de la release GitHub : acceptée');
  ok(!isAllowedDownloadUrl('http://github.com/cchopinpro-eu/roaddeck/releases/download/v1.4.1/x.exe'), 'http : refusé');
  ok(!isAllowedDownloadUrl('https://github.com/autre/roaddeck/releases/download/v1.4.1/x.exe') && !isAllowedDownloadUrl('https://github.com/cchopinpro-eu/roaddeck2/releases/download/v1.4.1/x.exe'), 'autre dépôt : refusé');
  ok(!isAllowedDownloadUrl('https://github.com.evil.example/cchopinpro-eu/roaddeck/releases/download/v1.4.1/x.exe') && !isAllowedDownloadUrl('https://evil.example/cchopinpro-eu/roaddeck/releases/download/v1.4.1/x.exe'), 'autre site : refusé');
  ok(!isAllowedDownloadUrl('https://github.com:444/cchopinpro-eu/roaddeck/releases/download/v1.4.1/x.exe') && !isAllowedDownloadUrl('https://a:b@github.com/cchopinpro-eu/roaddeck/releases/download/v1.4.1/x.exe'), 'port ou identifiants : refusé');
  ok(!isAllowedDownloadUrl(D + '../../../../evil/x/releases/download/a/b.exe') && !isAllowedDownloadUrl(D + '%2e%2e%2fx.exe') && !isAllowedDownloadUrl(D + 'a/b.exe'), '« .. », encodage ou sous-dossier : refusé');
  ok(!isAllowedDownloadUrl('https://objects.githubusercontent.com/x') && !isAllowedDownloadUrl(null) && !isAllowedDownloadUrl('nimporte'), 'stockage GitHub en direct, vide ou illisible : refusé (seul le lanceur suit la redirection)');
  const a141 = (name, url) => ({ name, browser_download_url: url || D + name, size: 71278592 });
  let si = setupInstaller([a141('RoadDeck-1.4.1-win64.zip'), a141('RoadDeck-Setup.exe'), a141('RoadDeck-Setup.exe.sha256'), a141('RoadDeck-Setup-1.4.1.exe'), a141('RoadDeck-Setup-1.4.1.exe.sha256')], '1.4.1');
  ok(si && si.name === 'RoadDeck-Setup-1.4.1.exe' && si.url === D + 'RoadDeck-Setup-1.4.1.exe' && si.sha256Url === D + 'RoadDeck-Setup-1.4.1.exe.sha256' && si.size === 71278592, 'installeur de la version et son .sha256 choisis (pas la copie au nom fixe)');
  ok(setupInstaller([a141('RoadDeck-Setup-1.4.1.exe')], '1.4.1') === null, "sans .sha256 : pas d'installation automatique");
  ok(setupInstaller([a141('RoadDeck-Setup.exe'), a141('RoadDeck-Setup.exe.sha256')], '1.4.1') === null, "seulement la copie au nom fixe : pas d'installation automatique");
  ok(setupInstaller([a141('RoadDeck-Setup-1.4.0.exe'), a141('RoadDeck-Setup-1.4.0.exe.sha256')], '1.4.1') === null, "installeur d'une autre version : refusé");
  ok(setupInstaller([a141('RoadDeck-Setup-1.4.1.exe', 'https://evil.example/RoadDeck-Setup-1.4.1.exe'), a141('RoadDeck-Setup-1.4.1.exe.sha256')], '1.4.1') === null, 'installeur hébergé ailleurs : refusé');
  ok(setupInstaller(null, '1.4.1') === null && setupInstaller([a141('RoadDeck-Setup-1.4.1.exe'), a141('RoadDeck-Setup-1.4.1.exe.sha256')], null) === null, 'sans fichiers ou sans version : null');
  gh = fakeGitHub({ [REL]: release('v1.4.1', { assets: [a141('RoadDeck-Setup-1.4.1.exe'), a141('RoadDeck-Setup-1.4.1.exe.sha256'), a141('RoadDeck-Setup.exe')] }) });
  u = new UpdateChecker({ current: '1.4.0', fetch: gh.fetch, now });
  s = await u.check();
  ok(s.available && s.setup && s.setup.name === 'RoadDeck-Setup-1.4.1.exe' && /\.sha256$/.test(s.setup.sha256Url), 'état : champ « setup » pour le lanceur');
  ok(new UpdateChecker({ current: '1.4.1', fetch: gh.fetch, now }).status().setup === null, 'déjà à jour : pas de « setup »');
  on = true;
  u = new UpdateChecker({ current: '1.4.0', fetch: gh.fetch, now, enabled: () => on });
  await u.check();
  on = false;
  ok(u.status().setup === null, "vérification désactivée : pas de « setup » (rien ne s'installe)");

  // --- démarrage : minuteries non bloquantes
  u = new UpdateChecker({ current: '1.2.0', fetch: fakeGitHub({}).fetch, now }).start();
  ok(u._timers.length === 2, 'start() : première vérification différée et sondage périodique');
  u.stop();

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(fails ? `\n${fails} échec(s)` : '\nTous les tests de détection des mises à jour passent.');
  process.exit(fails ? 1 : 0);
})();
