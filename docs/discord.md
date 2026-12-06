# Statut Discord (pack « Statut Discord »)

RoadDeck affiche ce que vous faites dans le jeu sur votre profil Discord (« rich presence ») :

- **en course VTC** : « En course VTC — 12,40 € » ;
- **livraison** : « Livraison vers Paris » ;
- sinon : « En route vers … » (guidage) ou « Sur la route » ;
- dessous : la ville la plus proche et la vitesse, avec la durée depuis le début de l'activité.

Rien ne passe par Internet côté RoadDeck : le serveur parle à l'appli Discord **de votre PC** (IPC local). Pas de
webhook, pas de compte, pas de jeton. Le statut n'est mis à jour qu'en jeu (pas en mode Démo), au plus toutes les
15 secondes.

## Créer l'Application ID (une seule fois, 2 minutes)

Discord n'affiche un statut que pour une « application » déclarée chez lui ; c'est son nom qui apparaît
(« Joue à RoadDeck »). Chaque joueur crée la sienne :

1. Ouvrez <https://discord.com/developers/applications> et connectez-vous avec votre compte Discord.
2. Cliquez **New Application**, tapez le nom **RoadDeck**, cochez l'acceptation des conditions, puis **Create**.
3. Sur la page **General Information**, copiez l'**Application ID** (bouton **Copy** sous « Application ID », une
   suite de 17 à 20 chiffres).
4. Facultatif : **Rich Presence** › **Art Assets** › ajoutez une image (512 × 512, par exemple
   `web/icons/icon-512.png`) nommée exactement `roaddeck`. Sans elle, le statut s'affiche sans image.
5. Dans l'appli RoadDeck : **Packs** › **Statut Discord**, collez l'Application ID, **Enregistrer** : le pack
   s'active. Lancez Discord (appli de bureau) et le jeu.

Dans Discord, **Paramètres utilisateur** › **Confidentialité de l'activité** › « Partager mon activité » doit être
activé.

## Fonctionnement

- Réglages dans `server/data/settings.json` : `discordClientId` (l'Application ID) et `modules.discord`. Le pack
  reste coupé tant que l'ID n'est pas renseigné.
- Discord pas lancé : RoadDeck réessaie discrètement toutes les 30 s (une seule ligne au journal). L'écran Packs
  indique l'état : « Connecté à Discord » ou « Discord non détecté ».
- Pack coupé, ou retour en mode Démo : le statut est effacé.
- Application ID refusé par Discord : message dans l'écran Packs (« Discord a refusé la connexion »), vérifiez l'ID.
- Variable d'environnement `ROADDECK_DISCORD=0` : statut Discord désactivé quel que soit le réglage.

## Technique (server/discord.js)

Protocole IPC de Discord, en Node pur :

- tube nommé `\\?\pipe\discord-ipc-0` à `-9` sous Windows (socket `discord-ipc-N` dans `$XDG_RUNTIME_DIR` ailleurs) ;
- trame : en-tête de 8 octets little-endian (op, longueur) puis le JSON ;
- op 0 `{ v: 1, client_id }`, réponse `DISPATCH READY` ; op 1 `{ cmd: 'SET_ACTIVITY', args: { pid, activity }, nonce }` ;
  op 3 PING → op 4 PONG ; op 2 CLOSE (ID refusé).

Test : `node test/discord.js` (faux Discord sur un tube nommé de test).
