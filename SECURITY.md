# Sécurité

## Versions suivies

Seule la dernière version publiée (page *Releases*) reçoit des correctifs de sécurité.

## Signaler une faille

**N'ouvrez pas de ticket public.** Utilisez le signalement privé de GitHub : onglet **Security** du dépôt, puis
**Report a vulnerability**. Décrivez la faille, la version touchée et comment la reproduire. Vous recevrez une
réponse sous deux semaines au plus ; le correctif sera publié avant tout détail public, et vous serez crédité si
vous le souhaitez.

## Modèle de sécurité (à connaître)

- RoadDeck est fait pour un **réseau local de confiance** (votre Wi-Fi domestique). L'appli web, son WebSocket et
  son API **n'ont pas d'authentification** : toute personne du même réseau peut voir la télémétrie, lancer un
  itinéraire ou changer les réglages de RoadDeck. **Ne l'exposez pas sur Internet** (pas de redirection de port,
  pas de tunnel public) et n'ouvrez le pare-feu qu'en profil « Privé » (ce que fait l'installateur).
- Certaines actions sensibles (dossier du jeu, régénération de la carte, téléchargement de la voix, redémarrage)
  sont réservées aux requêtes venant du PC lui-même.
- Le certificat HTTPS est auto-signé, créé sur le PC et propre à chaque installation ; sa clé privée reste dans le
  dossier de données de RoadDeck et ne doit pas être partagée.
- Le plugin de télémétrie n'écoute pas le réseau : il envoie en UDP vers `127.0.0.1` uniquement.
- RoadDeck lit les fichiers du jeu et des mods **sans les modifier**. Les seuls téléchargements faits au besoin sont
  la voix Piper (dépôts officiels `rhasspy` sur GitHub et Hugging Face) et, en repli, les données d'idf-map.fr.

Sont notamment des failles : exécution de code ou lecture de fichiers arbitraires via l'appli web, écriture hors
des dossiers de RoadDeck, contournement de la restriction « depuis le PC seulement ».
