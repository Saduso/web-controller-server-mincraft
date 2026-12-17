# Panel Minecraft (façon Aternos)

Site pour gérer un serveur Minecraft depuis n'importe où, en plusieurs pages :

| Page | Ce qu'on y fait |
|---|---|
| **Accueil** | Résumé (version, monde, mods, dernière sauvegarde), joueurs connectés, démarrer / arrêter / redémarrer, console en direct |
| **Joueurs** | Voir les joueurs en ligne, activer et gérer la whitelist, donner ou retirer les droits opérateur (admin) |
| **Options** | `server.properties` : description, mode de jeu, difficulté, PvP, whitelist, distances, etc. |
| **Mondes** | Créer / activer / réinitialiser / supprimer un monde, importer un zip, sauvegardes (créer, télécharger, restaurer) |
| **Versions** | Installer Vanilla, Paper (plugins), Fabric, Forge ou NeoForge (mods) |
| **Mods** | Recherche Modrinth + installation en un clic (avec dépendances), modpacks, ou dépôt de `.jar` / `.zip` / `.mrpack` |

## Deux modes : simulation et normal

Les deux modes utilisent le même code. La simulation affiche un faux serveur et ne lance pas Minecraft ; le mode normal pilote le vrai serveur installé sur la machine.

### Simulation

```bash
npm install
npm run start:simulation
# http://localhost:3000 — mot de passe : changeme
```

`npm run dev` reste aussi disponible comme raccourci de simulation.

### Mode normal avec un vrai serveur

Le panel doit tourner **sur la même machine/VM que le serveur Minecraft**, avec Java installé
(Java 21 pour les versions récentes). Plus besoin de copier un jar : tout se fait depuis la page *Versions*.

```bash
npm install
ADMIN_PASSWORD='un-vrai-mot-de-passe' CONTACT='ton@email.fr' npm run start:normal
```

Puis : page **Versions** → choisis un type et une version → accepte l'EULA → Installer → page **Accueil** → Démarrer.

`npm start` reste disponible comme raccourci du mode normal.

Pour lancer les deux en même temps, utilise des ports et dossiers distincts, par exemple `PORT=3001 SERVER_DIR=./minecraft-sim BACKUP_DIR=./backups-sim npm run start:simulation` pour la simulation. Le mode normal peut alors garder ses dossiers et son port habituels.

| Variable | Défaut | Rôle |
|---|---|---|
| `ADMIN_PASSWORD` | `changeme` | Mot de passe de connexion |
| `PORT` | `3000` | Port du panel |
| `SERVER_DIR` | `./minecraft` | Dossier du serveur Minecraft |
| `BACKUP_DIR` | `./backups` | Où sont stockées les sauvegardes |
| `PUBLIC_ADDRESS` | nom d'hôte de la requête | Adresse affichée aux joueurs sur l'accueil |
| `JAVA_BIN` / `JAVA_ARGS` | `java` / `-Xms1G -Xmx2G` | Java et mémoire |
| `CONTACT` | `self-hosted` | Email ou URL ajouté au User-Agent (Paper et Modrinth demandent d'être identifiable) |
| `MAX_UPLOAD_MB` | `2048` | Taille max d'un fichier déposé |
| `DOWNLOAD_HOSTS` | `cdn.modrinth.com,github.com,...` | Sites autorisés pour télécharger des mods |
| `SIMULATE` | — | `1` = faux serveur pour tester |

## Mods : comment ça marche

- **Fabric, Forge et NeoForge** → dossier `mods/`. Lors de l'installation, choisis la version précise du loader compatible avec la version Minecraft sélectionnée. **Paper** → dossier `plugins/`. **Vanilla** n'accepte ni l'un ni l'autre.
- **Rechercher** : catalogue Modrinth, filtré sur ta version de Minecraft et ton loader. Les dépendances obligatoires sont installées avec.
- **Modpacks** : modpacks Modrinth (`.mrpack`) pour **Fabric, Forge ou NeoForge**. L'installation met le bon chargeur et télécharge les fichiers serveur. Les mods « client uniquement » sont ignorés.
- **Importer** : un `.jar` (un mod), un `.zip` (tous les `.jar` à l'intérieur sont placés dans `mods/`) ou un `.mrpack`.
- Pas encore géré : modpacks CurseForge.

## Choisir la VM plus tard

- Le panel (port 3000) et Minecraft (port 25565) sont indépendants : n'ouvre le 25565 que pour les joueurs.
- **HTTPS obligatoire** si le panel est sur internet : le plus simple est Caddy (`reverse_proxy localhost:3000`).
  Sans HTTPS, le mot de passe circule en clair. Le panel donne la main sur le serveur, donc choisis un vrai mot de passe.
- **Garder le panel actif** : service systemd ou `pm2 start server.js`.
- Si le panel et Minecraft devaient un jour être sur deux machines, il suffit d'écrire `drivers/ssh.js` avec la même
  interface que `drivers/local.js` (`start`, `stop`, `sendCommand`, événements `log` et `status`).

## Tests

```bash
node test/run.js   # tests d'API contre de faux Mojang / Paper / Fabric / Forge / NeoForge / Modrinth (sans internet)
node test/simulation.js # vérifie que les installations en simulation ne créent aucun fichier serveur
node test/ui.js    # parcours complet dans un vrai navigateur (nécessite Playwright)
```

Ces tests utilisent un faux upstream : ils vérifient la logique du panel, **pas** les vrais formats des API
distantes, qui n'ont pas pu être testés en direct (voir ci-dessous).

## Limites actuelles

- Un seul mot de passe admin ; sessions en mémoire (redémarrer le panel déconnecte).
- Pas encore : extinction automatique à l'inactivité (le « sleep » d'Aternos), sauvegardes planifiées, éditeur de fichiers, plusieurs serveurs, modpacks CurseForge.
- Sauvegardes : à chaud, le panel fige les écritures quelques secondes (`save-off`) pour une copie cohérente.
