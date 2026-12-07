'use strict';
// RoadDeck VTC : clients (prénoms, profils, répliques vocales) et étiquettes des lieux de la carte.
// Données seulement, aucune dépendance : server/vtc.js tire les clients et choisit les répliques.
//
// Répliques : bienveillantes, sans cliché. Trois moments : montée (board), pendant la course (1 à 2 au plus,
// déclenchées par le contexte : voir CTX), descente (selon la note : good ≥ 5, ok = 4, bad ≤ 3).
// {dest}, {via}, {name} sont remplacés au moment de parler.

// ------------------------------------------------------------------ prénoms (g : 'f' | 'm', voix du client)
const NAMES = {
  f: ['Camille', 'Léa', 'Inès', 'Chloé', 'Manon', 'Sarah', 'Jade', 'Emma', 'Aïcha', 'Zoé', 'Nadia', 'Clara', 'Lina', 'Elsa',
    'Margaux', 'Fatou', 'Alice', 'Romane', 'Maëlys', 'Pauline', 'Juliette', 'Yasmine', 'Sofia', 'Anaïs', 'Mei', 'Leïla', 'Océane',
    'Agathe', 'Salomé', 'Nour', 'Héloïse', 'Lucie', 'Mélanie', 'Bérénice', 'Awa', 'Laura', 'Charlotte', 'Amira'],
  m: ['Hugo', 'Yanis', 'Lucas', 'Nathan', 'Théo', 'Karim', 'Louis', 'Mathis', 'Julien', 'Antoine', 'Mehdi', 'Paul', 'Rayan',
    'Samuel', 'Victor', 'Bilal', 'Quentin', 'Adam', 'Sofiane', 'Thomas', 'Moussa', 'Baptiste', 'Arthur', 'Malik', 'Diego',
    'Olivier', 'Tiago', 'Wei', 'Ibrahim', 'Maxime', 'Nicolas', 'Félix', 'Omar', 'Jules'],
};
// Prénoms plus fréquents chez les seniors
const SENIOR_NAMES = {
  f: ['Monique', 'Jacqueline', 'Françoise', 'Michèle', 'Simone', 'Josiane', 'Gisèle', 'Colette', 'Yvette', 'Denise', 'Fatima', 'Paulette'],
  m: ['Bernard', 'Gérard', 'Jacques', 'Michel', 'Robert', 'André', 'René', 'Alain', 'Marcel', 'Ahmed', 'Roger', 'Claude'],
};

// ------------------------------------------------------------------ profils
// w : poids des fautes dans la note (speeding, harsh = freinages + accélérations, crash, late) ;
// g : seuils de conduite brusque multipliés (< 1 = plus sensible) ; tip : pourboire multiplié ; strict : toute faute
// plafonne la note à 4 ; hours : heures du jeu où ce client apparaît ; cats : poids par catégorie.
const PROFILES = {
  classique: {
    id: 'classique', label: 'Classique', short: 'Classique', desc: 'Client régulier, sans exigence particulière',
    w: { speeding: 1, harsh: 1, crash: 1, late: 1 }, g: 1, tip: 1, xp: 0,
    cats: { standard: 34, confort: 22, van: 10, premium: 6 },
  },
  presse: {
    id: 'presse', label: 'Pressé', short: 'Pressé', desc: 'Bonus si la course est rapide, pénalité si elle traîne',
    w: { speeding: 1, harsh: 1, crash: 1, late: 1.5 }, g: 1, tip: 1.1, xp: 10,
    cats: { standard: 14, confort: 14, van: 4, premium: 12 },
  },
  touriste: {
    id: 'touriste', label: 'Touriste', short: 'Touriste', desc: 'Veut passer devant un lieu de la carte en chemin',
    w: { speeding: 1, harsh: 1, crash: 1, late: 1 }, g: 1, tip: 1.2, xp: 10,
    cats: { standard: 10, confort: 12, van: 12, premium: 8 },
  },
  soiree: {
    id: 'soiree', label: 'Sortie de soirée', short: 'Soirée', desc: 'Courses tardives, de bonne humeur',
    w: { speeding: 1, harsh: 0.8, crash: 1, late: 0.8 }, g: 1.05, tip: 1.1, xp: 5,
    hours: (h) => h >= 21 || h < 5,
    cats: { standard: 18, confort: 10, van: 8, premium: 4 },
  },
  business: {
    id: 'business', label: 'Business', short: 'Business', desc: 'Exige une conduite parfaite, gros pourboire',
    w: { speeding: 1.5, harsh: 1.5, crash: 1.5, late: 1.5 }, g: 0.9, tip: 1.7, strict: true, xp: 15,
    hours: (h) => h >= 6 && h < 22,
    cats: { standard: 4, confort: 18, van: 2, premium: 40 },
  },
  senior: {
    id: 'senior', label: 'Senior', short: 'Senior', desc: 'Conduite douce exigée : freinages et accélérations comptent double',
    w: { speeding: 1.3, harsh: 2, crash: 1.5, late: 1 }, g: 0.8, tip: 1.2, xp: 10,
    hours: (h) => h >= 7 && h < 21,
    cats: { standard: 10, confort: 14, van: 4, premium: 6 },
  },
  famille: {
    id: 'famille', label: 'Famille', short: 'Famille', desc: 'Avec des enfants : douceur et prudence',
    w: { speeding: 1.3, harsh: 1.5, crash: 1.5, late: 1 }, g: 0.9, tip: 0.9, xp: 10,
    hours: (h) => h >= 7 && h < 21.5,
    cats: { standard: 4, confort: 6, van: 40, premium: 4 },
  },
  etudiant: {
    id: 'etudiant', label: 'Étudiant', short: 'Étudiant', desc: 'Petit budget, plutôt détendu',
    w: { speeding: 0.9, harsh: 0.8, crash: 1, late: 0.8 }, g: 1.05, tip: 0.5, xp: 0,
    cats: { standard: 16, confort: 2, van: 6, premium: 0 },
  },
};

// ------------------------------------------------------------------ répliques
// mid : contexte -> répliques (voir CTX dans vtc.js : harsh, speeding, onTime, behind, via, chat, call, kids, early, jam)
const LINES = {
  classique: {
    board: ['Bonjour ! {dest}, s’il vous plaît.', 'Bonjour, merci d’être venu. On va à {dest}.', 'Salut ! Direction {dest}.'],
    mid: {
      chat: ['Il y a du monde aujourd’hui, non ?', 'Ça fait longtemps que vous êtes chauffeur ?', 'Vous pouvez mettre un peu de musique si vous voulez.'],
      harsh: ['Oh, ça secoue un peu !'], speeding: ['On n’est pas si pressés, vous savez.'], jam: ['Pas de souci pour les bouchons, ce n’est pas de votre faute.'],
    },
    good: ['Merci, c’était parfait. Bonne journée !', 'Super trajet, merci beaucoup !'],
    ok: ['Merci, bonne continuation.', 'Merci, au revoir.'],
    bad: ['Bon… merci quand même.', 'On est arrivés, c’est l’essentiel.'],
  },
  presse: {
    board: ['Bonjour, je suis un peu en retard : {dest}, le plus vite possible, mais prudemment !', 'Bonjour ! J’ai un rendez-vous à {dest}, on peut y aller ?'],
    mid: {
      onTime: ['Super, on avance bien. Je devrais être à l’heure.', 'Parfait, ça roule !'],
      behind: ['Ça va être juste…', 'Il reste encore beaucoup ?'],
      jam: ['Oh non, des bouchons… Tant pis, vous n’y pouvez rien.'],
      speeding: ['Rapide, oui, mais pas dangereux, hein !'],
    },
    good: ['Pile à l’heure, merci infiniment !', 'Génial, je ne serai pas en retard. Merci !'],
    ok: ['Merci, je file !', 'Merci, il faut que je coure.'],
    bad: ['Je vais être en retard… Au revoir.', 'C’était long. Bon, au revoir.'],
  },
  touriste: {
    board: ['Bonjour ! On peut passer devant {via} en allant à {dest} ? J’aimerais le voir.', 'Bonjour ! Première fois dans le coin : si on pouvait passer par {via}, ce serait génial.'],
    mid: {
      via: ['Oh, c’est magnifique ! Merci pour le détour.', 'Super, j’ai pu prendre une photo. Merci !'],
      chat: ['Vous avez un endroit à me conseiller dans le coin ?', 'C’est joli par ici.'],
      harsh: ['Oups, j’ai failli lâcher mon téléphone !'],
    },
    good: ['Merci, quelle belle balade !', 'Merci beaucoup, j’ai adoré le trajet.'],
    ok: ['Merci, bonne journée.', 'Merci pour la visite.'],
    bad: ['Merci… Un peu agité, ce trajet.', 'Bon, au revoir.'],
  },
  soiree: {
    board: ['Bonsoir ! Merci d’être là, direction {dest}.', 'Bonsoir ! Super soirée, mais je rentre : {dest}, s’il vous plaît.'],
    mid: {
      chat: ['Vous travaillez tard, vous aussi !', 'Vous avez passé une bonne soirée ?', 'J’ai encore la musique du concert dans la tête.'],
      harsh: ['Tout doux, tout doux !'], jam: ['Des bouchons à cette heure-ci ? Incroyable !'],
    },
    good: ['Merci, bonne nuit et bon courage !', 'Merci, vous êtes top, bonne nuit !'],
    ok: ['Merci, bonne nuit.', 'Merci, à la prochaine.'],
    bad: ['Merci… Bonne nuit.', 'Bon, on est arrivés. Bonne nuit.'],
  },
  business: {
    board: ['Bonjour. {dest}, s’il vous plaît. Je dois passer un appel, merci de rouler en douceur.', 'Bonjour. On va à {dest}. J’ai une réunion juste après.'],
    mid: {
      call: ['Oui, j’arrive dans quelques minutes. Je vous rappelle.', 'Parfait, envoyez-moi le dossier, je le lis en route.'],
      harsh: ['Doucement, s’il vous plaît, je relis un document.'], speeding: ['Restons dans les limites, merci.'],
      jam: ['Des bouchons… Je préviens mon rendez-vous, pas de souci.'],
    },
    good: ['Impeccable, merci. Je vous recommanderai.', 'Parfait, merci. Bonne journée.'],
    ok: ['Merci. Au revoir.', 'Bien, merci.'],
    bad: ['La conduite laissait à désirer. Au revoir.', 'Je m’attendais à mieux. Au revoir.'],
  },
  senior: {
    board: ['Bonjour, merci de m’attendre. Je vais à {dest}, doucement s’il vous plaît.', 'Bonjour ! {dest}, s’il vous plaît. Je n’aime pas trop la vitesse, vous savez.'],
    mid: {
      harsh: ['Doucement, s’il vous plaît, j’ai le dos fragile.', 'Oh là, on n’est pas pressés !'],
      speeding: ['Vous pouvez ralentir un peu, s’il vous plaît ?'],
      chat: ['De mon temps, il y avait moins de voitures par ici.', 'Vous conduisez bien, c’est agréable.'],
      jam: ['Ce n’est pas grave, j’ai tout mon temps.'],
    },
    good: ['Merci beaucoup, c’était très agréable. Bonne journée !', 'Quel chauffeur prudent, merci !'],
    ok: ['Merci bien, au revoir.', 'Merci, bonne journée.'],
    bad: ['C’était un peu brusque pour mon dos… Au revoir.', 'C’était un peu brusque pour moi. Au revoir.'],
  },
  famille: {
    board: ['Bonjour ! On est avec les enfants, merci d’avoir un peu de place. Direction {dest}.', 'Bonjour ! Les enfants, on attache sa ceinture. On va à {dest}, merci.'],
    mid: {
      kids: ['Les enfants, on reste assis, d’accord ?', 'Dites merci au chauffeur, les enfants !'],
      harsh: ['Doucement, il y a les enfants derrière.'], speeding: ['On peut ralentir un peu ? Les petits ont peur.'],
      jam: ['Encore des bouchons… Allez, on chante une chanson !'],
    },
    good: ['Merci beaucoup, les enfants ont adoré !', 'Merci, trajet parfait. Bonne journée !'],
    ok: ['Merci, bonne journée.', 'Merci, au revoir.'],
    bad: ['Merci… Les enfants ont été un peu secoués.', 'Bon, on est arrivés. Au revoir.'],
  },
  etudiant: {
    board: ['Salut ! {dest}, s’il te plaît… euh, s’il vous plaît !', 'Bonjour ! J’ai cours à {dest}, merci.'],
    mid: {
      chat: ['J’ai un partiel demain, je révise dans la voiture.', 'C’est sympa, votre voiture.'],
      jam: ['Les bouchons, c’est mon quotidien.'],
    },
    good: ['Merci, trop bien ! Bonne journée.', 'Merci beaucoup, parfait !'],
    ok: ['Merci, salut !', 'Merci, bonne journée.'],
    bad: ['Merci… À plus.', 'Bon, j’y suis. Salut.'],
  },
};
// Répliques des incidents (tous profils)
const INCIDENT_LINES = {
  sick: ['Excusez-moi, je ne me sens pas bien… Vous pouvez vous arrêter dès que possible ?', 'Pardon, j’ai mal au cœur… On peut s’arrêter un instant ?'],
  sickBetter: ['Merci, ça va mieux. On peut repartir.', 'Merci beaucoup, ça va mieux maintenant.'],
  sickLate: ['Vous auriez pu vous arrêter plus vite…'],
  reroute: ['Finalement, vous pouvez plutôt me déposer à {dest} ?', 'Changement de programme : on va à {dest}, s’il vous plaît.'],
  noshowLate: ['Désolé pour l’attente ! Merci de m’avoir attendu.', 'Pardon, je n’arrivais pas à trouver la voiture !'],
  lostThanks: ['Merci mille fois ! Je cherchais partout.', 'Oh merci, vous êtes génial !'],
  early: ['Bonjour ! Vous êtes en avance, j’arrive à l’heure prévue.'],
};
const LOST_ITEMS = ['son téléphone', 'son écharpe', 'son parapluie', 'ses clés', 'son portefeuille', 'un sac', 'ses lunettes', 'sa veste'];

// ------------------------------------------------------------------ catégories, types de course
const CATEGORIES = [
  { id: 'standard', label: 'Standard', k: 1, tier: 0, minRating: 0, desc: 'Courses de tous les jours' },
  { id: 'confort', label: 'Confort', k: 1.3, tier: 1, minRating: 4.6, desc: 'Berline : clients exigeants, meilleur tarif' },
  { id: 'van', label: 'Van', k: 1.45, tier: 2, minRating: 4.5, desc: 'Familles et groupes, jusqu’à 6 places' },
  { id: 'premium', label: 'Premium', k: 1.9, tier: 3, minRating: 4.8, desc: 'Clients business : conduite parfaite exigée' },
];
const KINDS = {
  normal: { id: 'normal', label: 'Course' },
  shared: { id: 'shared', label: 'Partagée' },
  booking: { id: 'booking', label: 'Réservation' },
  long: { id: 'long', label: 'Longue course' },
  return: { id: 'return', label: 'Objet oublié' },
};

// ------------------------------------------------------------------ étiquettes des lieux
// Lieux remarquables (touristes), salles et stades (sorties d'événements), quartiers d'affaires (business), aéroports
// et gares (longues courses), lieux de sortie (soirée). Noms de sociétés et de lieux de la carte du jeu.
const TAG_RULES = [
  ['landmark', /disney|hippodrome|foire du tr[ôo]ne|cit[ée] de l|rosa bonheur|ch[âa]teau|mus[ée]e|cath[ée]drale|basilique|tour |parc |jardin|ferme p[ée]dagogique|march[ée] de|op[ée]ra|monument|arc de|bois de|zoo/i],
  ['venue', /hippodrome|rosa bonheur|foire du tr[ôo]ne|disney|stade|arena|z[ée]nith|bercy|olympia|palais des sports|accor|concert|th[ée][âa]tre/i],
  ['business', /synnex|microcertec|office|minist[èe]re|mairie|edf|sncf|eiffage|vinci|geodis|ups|d[ée]partement|renault|derichebourg|ratp|h[ôo]pital|la poste|bureau|si[èe]ge|tour |d[ée]fense|business|centre d'affaires|cit[ée] de l/i],
  ['airport', /a[ée]roport|airport|orly|roissy|charles-de-gaulle|cdg|beauvais|terminal/i],
  ['station', /gare|sncf|rer|ratp|station de m[ée]tro/i],
  ['shop', /auchan|carrefour|leclerc|lidl|monoprix|franprix|westfield|cr[ée]teil - soleil|bercy 2|conforama|castorama|leroy merlin|truffaut|gifi|b&m|march[ée]|supermarch|g20|coccinelle|pharmacie/i],
  ['night', /rosa bonheur|foire du tr[ôo]ne|bar|restaurant|l[ée]on|mcdonald|cin[ée]ma|bowling|disney/i],
];
function placeTags(name) {
  const tags = [];
  for (const [t, re] of TAG_RULES) if (re.test(name)) tags.push(t);
  return tags;
}

// ------------------------------------------------------------------ voix des clients (Piper, voix PC)
// Voix installées autres que celle du GPS, selon le genre du prénom ; chaque client garde la même (numéro c.voice tiré à
// la création du client, 0..999) pendant toute sa course. Locuteurs de fr_FR-mls-medium (125 au total) retenus le
// 07/12 sur trois phrases tests chacun : bruit de fond entre les mots sous -55 dB, débit de 3,5 à 5,4 syllabes/s,
// hauteur stable ; genre d'après la hauteur moyenne F0 (hommes 94 à 122 Hz, femmes 163 à 221 Hz). Écartés : souffle ou
// bruit de fond audible, débit traînant (< 3,4 syll./s) ou précipité (> 5,7), hauteur instable.
const MLS = (n) => `fr_FR-mls-medium#${n}`;
const CLIENT_VOICES = {
  f: ['fr_FR-upmc-medium#jessica', 'fr_FR-siwis-low', ...[13658, 3060, 6381, 11875, 13611, 12899, 10620].map(MLS), 'fr_FR-siwis-medium'],
  m: ['fr_FR-tom-medium', 'fr_FR-upmc-medium#pierre', 'fr_FR-gilles-low', ...[5525, 4699, 2825, 753, 10065, 1817].map(MLS)],
};
// Débit (et hauteur) par profil : le WAV est relu un peu plus lent ou plus vite (pcvoice.prepare)
const CLIENT_RATE = { senior: 0.93, presse: 1.06, business: 0.98, etudiant: 1.04, soiree: 1.02, famille: 1.0, touriste: 1.01, classique: 1.0 };
// Voix d'un client : v = { g, v, p } (genre, numéro, profil) ; has(id) : voix installée ; gps : voix du GPS (évitée).
// Renvoie { voice, rate, keep } (voice absente : aucune voix installée, celle du GPS est relue décalée)
function clientVoice(v, has, gps) {
  if (!v) return null;
  let pool = (CLIENT_VOICES[v.g] || CLIENT_VOICES.f).filter((id) => has(id));
  const others = pool.filter((id) => id !== gps);
  if (others.length) pool = others;
  const n = v.v >>> 0;
  const voice = pool.length ? pool[n % pool.length] : undefined;
  let rate = (CLIENT_RATE[v.p] || 1) + ((n % 7) - 3) * 0.012;
  // même voix que le GPS (aucune autre installée) : timbre nettement décalé
  if (!voice || voice === gps) rate = rate >= 1 ? Math.max(rate, 1.08) : Math.min(rate, 0.92);
  return { voice, rate: Math.round(rate * 100) / 100, keep: true };
}

module.exports = { CLIENT_VOICES, CLIENT_RATE, clientVoice, NAMES, SENIOR_NAMES, PROFILES, LINES, INCIDENT_LINES, LOST_ITEMS, CATEGORIES, KINDS, placeTags };
