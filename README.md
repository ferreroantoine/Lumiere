# Lumière

**Lumière** est une application pour parcourir, télécharger et regarder vos films et séries :
le catalogue vient de [TMDB](https://www.themoviedb.org), les fichiers d'une ou plusieurs
**extensions Stremio** (celle de 111477 par défaut), avec une interface au design **Liquid
Glass** inspiré d'Apple : barres et
commandes en verre qui flottent au-dessus du contenu, réfraction de la lumière sur les bords,
reflets qui suivent le pointeur, ambiance colorée par les affiches.

![Accueil de Lumière](docs/captures/accueil.jpg)

---

## Fonctionnalités

- **Catalogue films et séries** : tendances, titres populaires et recherche de **TMDB**, avec les
  fichiers fournis par des **extensions Stremio** — autant que vous voulez, par ordre de
  préférence : leurs versions sont réunies sur chaque fiche, et quand plusieurs proposent le même
  fichier, la suivante prend le relais si le lien de la première est refusé. Recherche
  instantanée (sans accents ni majuscules), tri par **popularité** comme sur la page
  « Populaires » de TMDB (par défaut, accueil compris) ou par sorties récentes, titre, année,
  note, filtre par genre, défilement infini.
- **Fiches détaillées** : affiche, image de fond, résumé, note, genres, durée, accroche
  (via TMDB, facultatif) ; toutes les **versions** disponibles avec leurs caractéristiques
  (4K, HDR, Dolby Vision, H.265, DD+ 5.1, MULTi, VFF, VOSTFR…) ; **saisons et épisodes** avec
  titres, résumés et vignettes.
- **Téléchargements** : file d'attente persistante, plusieurs téléchargements en parallèle,
  **pause / reprise** (même après un redémarrage, sans repartir de zéro), nouvelles tentatives
  automatiques, limite de débit, progression en temps réel ; téléchargement d'un film, d'un
  épisode, d'une saison ou d'une série entière.
- **Bibliothèque locale** rangée automatiquement (`Films/…`, `Séries/<série>/Saison 01/…`),
  lecture hors ligne, suppression, enregistrement d'un fichier sur l'appareil qui consulte
  l'interface (téléphone, autre PC).
- **Lecteur vidéo intégré** : lecture directe quand c'est possible, sinon **conversion à la
  volée avec ffmpeg** (MKV, HEVC 10 bits, HDR, AC3/DTS…), choix de la **piste audio** (français
  sélectionné automatiquement dans les releases MULTi), **sous-titres** intégrés, externes ou
  **trouvés en ligne** (OpenSubtitles.com, extensions Stremio de sous-titres comme OpenSubtitles
  v3 : ceux faits pour votre fichier exact passent en tête), décalage des sous-titres réglable,
  **reprise là où vous vous étiez arrêté**, **épisode suivant** automatique, plein écran,
  raccourcis clavier. On peut regarder **sans télécharger** (streaming depuis le lien de
  l'extension) ou depuis la copie locale.
- **Design Liquid Glass** : barre latérale flottante sous laquelle les illustrations
  s'étendent, barre d'onglets mobile qui se réduit au défilement (comme iOS 26), menus et
  dialogues en verre, contrôles segmentés à goutte « liquide », lecteur aux commandes
  flottantes. Réglage **Apparence** (Transparent, Teinté, Opaque) et respect des réglages
  d'accessibilité du système (transparence et animations réduites, contraste élevé).
- Interface **100 % en français**, thème sombre, adaptée au **mobile**, installable comme
  application (PWA), mise à jour **en temps réel**.

|                                                                |                                                               |
| -------------------------------------------------------------- | ------------------------------------------------------------- |
| ![Catalogue](docs/captures/films.jpg)                          | ![Fiche d'une série](docs/captures/serie.jpg)                 |
| ![Téléchargements en cours](docs/captures/telechargements.jpg) | ![Lecteur avec sous-titres](docs/captures/lecteur.jpg)        |
| ![Fiche d'un film](docs/captures/film.jpg)                     | ![Réglages d'apparence](docs/captures/apparence.jpg)          |
| ![Mobile : accueil](docs/captures/mobile.jpg)                  | ![Mobile : fiche d'une série](docs/captures/mobile-serie.jpg) |

> Les captures proviennent de la démonstration hors ligne incluse (`npm run demo`) : vidéos
> et affiches de test générées par ffmpeg.

---

## Démarrage rapide

### 1. Prérequis

| Logiciel                  | Version                                  | Installation                                                                                               |
| ------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| **Node.js**               | 22.22 ou plus récent (24 LTS recommandé) | <https://nodejs.org>                                                                                       |
| **ffmpeg** (avec ffprobe) | 5 ou plus récent                         | Windows : `winget install Gyan.FFmpeg` · macOS : `brew install ffmpeg` · Linux : `sudo apt install ffmpeg` |

ffmpeg sert à analyser et convertir les vidéos que le navigateur ne sait pas lire. Sans lui,
l'application fonctionne mais ne lit que les fichiers directement compatibles.

### 2. Installation et lancement

```bash
git clone https://github.com/antoineferrero-eng/Video.git lumiere
cd lumiere
npm install
npm run build
npm start
```

Ouvrez ensuite **<http://localhost:8484>**. Au premier lancement, une carte de bienvenue indique
ce qu'il reste à renseigner (clé TMDB, extension Stremio), avec les liens pour les obtenir, et
mène directement au bon endroit des paramètres.

### 3. Ajouter une clé TMDB (indispensable)

Créez un compte gratuit sur [themoviedb.org](https://www.themoviedb.org/settings/api), copiez
la « clé d'API » et collez-la dans **Paramètres → Sous-titres et clés → Clés d'API** (bouton
« Obtenir une clé »). C'est TMDB qui fournit le catalogue : sans clé, il reste vide ; dès la clé
enregistrée, le catalogue est importé. La clé apporte aussi affiches, résumés et
titres d'épisodes.

### 4. Choisir les extensions Stremio

Par défaut, Lumière demande les liens des fichiers à l'extension Stremio de 111477
(`https://st.111477.xyz/manifest.json`). Dans **Paramètres → Sources → Extensions Stremio**,
ajoutez d'autres extensions par leur lien d'installation (`stremio://…` ou
`https://…/manifest.json`, configuration comprise), rangez-les par ordre de préférence avec les
flèches, et vérifiez chacune avec **Tester**. Si vous avez configuré celle de 111477 sur
[st.111477.xyz](https://st.111477.xyz/) (nombre de liens par titre, serveurs…), remplacez
l'adresse par défaut par le lien obtenu.

### 5. Sous-titres en ligne (facultatif)

Sans réglage, Lumière cherche les sous-titres manquants avec l'extension Stremio
**OpenSubtitles v3** (gratuite, sans clé) quand vous ouvrez le menu des sous-titres du lecteur,
ou d'office si la langue de sous-titres préférée manque dans le fichier. Pour des résultats
calés sur votre fichier exact, créez une clé gratuite sur
[opensubtitles.com](https://www.opensubtitles.com/consumers) (rubrique « API consumers ») et
collez-la dans **Paramètres → Sous-titres et clés**, avec votre compte pour plus de
téléchargements par jour. D'autres extensions de sous-titres compatibles s'ajoutent par leur lien.
Lors d'une recherche, l'identifiant IMDb du titre, le nom et l'empreinte du fichier sont envoyés à
ces services ; videz la liste des extensions et la clé pour n'en contacter aucun.

### 6. Sites de streaming (facultatif)

Lumière peut lire lui-même un site de streaming : il ouvre la page d'un film ou d'un épisode,
suit ses lecteurs vidéo (iframes, boutons de choix du lecteur, scripts « packés » des
hébergeurs) et en extrait les flux **MP4** ou **HLS** (m3u8), à regarder tout de suite ou à
télécharger dans la bibliothèque.

1. **Paramètres → Sources → Sites de streaming** : donnez un nom, l'adresse d'un **film** et
   celle d'un **épisode**, en remplaçant ce qui change par des repères. Laissez une adresse vide
   si le site ne propose pas ce type de titre.
   - Site qui suit les identifiants TMDB : `https://site/embed/movie/{tmdb}` et
     `https://site/embed/tv/{tmdb}/{saison}/{episode}` (`{imdb}` pour les identifiants IMDb).
     Exemple, EmbedBandit : `https://embedbandit.com/embed/movie?tmdb={tmdb}` et
     `https://embedbandit.com/embed/tv/{tmdb}/{saison}/{episode}`.
   - Site avec une recherche : `https://site/?s={titre}`. Lumière suit alors le lien qui
     ressemble le plus au titre (mêmes mots, bonne année), puis, pour une série, ceux de la
     saison et de l'épisode (« saison-2/episode-5 », « S02E05 », « 2x05 »).
   - Autres repères : `{titre_original}`, `{slug}` (« l-ete-85 »), `{slug_original}`,
     `{annee}`, `{type}` « film »/« serie », `{type_en}` « movie »/« series », `{saison2}` et
     `{episode2}` (sur deux chiffres).
2. **Tester** cherche les flux du titre le plus populaire du catalogue et indique combien ont été
   trouvés (avec un lien vers la page ouverte).

Sur la fiche, les flux d'un film rejoignent la liste de **Télécharger** ; une série a ses boutons
de saison pour chaque site. Les flux sont vérifiés un par un
(format, qualité, taille ou durée) ; les fichiers de moins de 20 Mo et les flux HLS de moins de
4 minutes (bandes-annonces, publicités) sont ignorés. Le lien d'un flux est redemandé au site
quand il expire. Les flux HLS passent par **ffmpeg** : lus en remultiplexage et téléchargés en
MP4 (vidéo et pistes audio recopiées, sans conversion) ; une pause les fait repartir du début.
Quand la lecture des pages ne donne rien (lecteur entièrement écrit en JavaScript, page trop
lente), Lumière ouvre la page dans un **Chromium sans interface** et relève les flux que le
lecteur demande (y compris dans ses iframes, après quelques clics). Chromium est inclus dans
l'image Docker ; ailleurs, il est cherché aux emplacements habituels (Chrome, Chromium, Edge)
ou indiqué par `CHROMIUM_PATH`. Limite : une vérification anti-robot interactive (case à
cocher, captcha) ne peut pas être passée.

### 7. Sites (loadix.fun…) et 1fichier premium (facultatif)

Pour un site qui donne des liens 1fichier mais impose une vérification anti-robot (loadix.fun,
par exemple), c'est **vous** qui obtenez le lien dans votre navigateur, et Lumière prend la
main une fois le lien 1fichier obtenu. Pour loadix.fun, Lumière liste en plus ses versions
1fichier (API publique du site) : il ne reste qu'à révéler celle choisie, avec votre compte.

Si votre box bloque le site (le navigateur affiche « connexion refusée », et
`Resolve-DnsName loadix.fun` répond `127.0.0.1`), passez Windows sur un DNS chiffré :
Paramètres → Réseau et Internet → Wi-Fi (ou Ethernet) → Propriétés du matériel → Attribution
du serveur DNS → Manuel, `1.1.1.1` et `1.0.0.1` en « Chiffré uniquement (DNS sur HTTPS) ».

1. **Paramètres → Sources → Sites** : ajoutez le site (nom et adresse). Le bouton **Ajouter loadix.fun** prépare sa recherche
   (`https://loadix.fun/search?q={titre}&type={type_en}`). Pour un autre site, faites une
   recherche, copiez l'adresse et remplacez-y le titre cherché par `{titre}` (autres repères :
   `{titre_original}`, `{annee}`, `{tmdb}`, `{imdb}`, `{type}` « film »/« serie », `{type_en}`
   « movie »/« series »).
2. Collez la **clé d'API de votre compte 1fichier premium** (1fichier.com → Mon compte →
   Paramètres → API) et vérifiez-la avec **Tester la clé**.
3. Glissez le bouton **« Envoyer à Lumière »** dans la barre de favoris de votre navigateur
   (facultatif).

### Sur la fiche d'un film ou d'une série

- **Sur le disque** : ce que vous avez déjà (téléchargé, en cours, ou déposé dans la
  bibliothèque), avec **Lecture**. Aucune source n'est interrogée à l'ouverture de la fiche.
- **Télécharger** (le film, ou la saison choisie pour une série) : **Chercher les sources**
  réunit leurs versions dans une seule liste, la meilleure qualité d'abord, chaque ligne
  commençant par sa provenance. Rien n'est demandé aux sources avant.
  - **Extensions Stremio** : « Meilleure version » pour un film ; « Toute la saison » ou
    « Épisode par épisode » pour une série (aussi pour regarder en streaming).
  - **c411** : ses releases, avec seeders et **Télécharger**.
  - **Un site de streaming** : pour un film, les flux trouvés (MP4 ou HLS, qualité) avec
    **Regarder** et **Télécharger** ; **Chercher à nouveau** relit la page. Pour une série, ses
    boutons **Toute la saison** (le meilleur flux de chaque épisode manquant) et **Épisode par
    épisode**.
  - **loadix.fun** : ses versions 1fichier du film (ou de la saison : saisons complètes
    d'abord) s'affichent avec leur qualité, langue et taille. **Révéler sur loadix.fun** ouvre
    la page du titre sur la version choisie ; cliquez sur « Révéler » (compte loadix,
    vérification anti-robot), copiez le lien 1fichier, revenez et faites **Ctrl+V**, ou
    utilisez le favori.
  - **Un autre site** : **Chercher sur …** ouvre le site sur la recherche du titre, et une
    fenêtre de Lumière vous guide : passez la vérification, choisissez la version (la saison
    complète pour une série), copiez le lien 1fichier, revenez et faites **Ctrl+V**. Le favori
    **« Envoyer à Lumière »** évite le copier-coller.

Lumière vérifie le lien (nom, taille), le rattache au film ou à la saison d'où vous êtes parti,
puis le télécharge sur le serveur : lien direct demandé à l'API 1fichier, plusieurs morceaux en
parallèle, reprise. Une **saison complète en archive .zip** est rangée épisode par épisode :

- archive non compressée (le cas habituel pour des vidéos) : ses épisodes se téléchargent un
  par un, à cocher, et se **regardent directement dans l'archive** (bouton ▶), sans rien
  télécharger ;
- archive compressée : téléchargée en entier, puis décompressée dans le dossier de la saison.

Les archives RAR ou 7z sont téléchargées telles quelles. Un lien se colle aussi depuis
**Téléchargements → Lien 1fichier**, ou n'importe où dans Lumière.

### 7. Torrents c411 (facultatif)

Lumière peut lister les releases du tracker privé **c411** sur la fiche d'un titre. Il faut un
compte c411 et sa **clé d'API Torznab** (votre profil sur c411.org) :
**Paramètres → Sources → Torrents (c411)**, puis **Tester la clé**. Sans clé, la source reste
désactivée (aucune requête n'est envoyée à c411).

Une fois la clé enregistrée, **Télécharger** propose ses versions c411 dans la liste ouverte par **Chercher les sources** : releases du film (ou de
la saison choisie, saison complète d'abord), avec qualité, langues, codecs, taille et seeders.
Saison, épisode ou intégrale sont déduits du nom de la release.

**Télécharger** sur une release fait tout depuis Lumière, sans passer par le site : le serveur
récupère le `.torrent` par l'API (avec votre clé), le confie à **qBittorrent**, suit
l'avancement dans **Téléchargements** (pause, reprise, annulation) et range les vidéos dans la
bibliothèque (`Films/<Titre (Année)>/`, `Séries/<Série>/Saison 02/` : un élément par
épisode d'une saison complète). Les fichiers en cours attendent dans
`<bibliothèque>/.torrents-en-cours`. Une fois terminés, ils restent partagés par qBittorrent
(ratio du tracker) ; supprimer le téléchargement avec ses fichiers retire aussi le torrent.

- **Avec Docker** : qBittorrent (`qbittorrent-nox`) est inclus dans l'image. Lumière le lance
  lui-même au premier téléchargement, avec son propre profil dans `data/qbittorrent` et une
  interface réservée à la machine : rien à régler. Ouvrez le port **6881** (TCP et UDP) sur la
  box vers la machine pour mieux partager.
- **Sans Docker**, ou pour utiliser votre propre qBittorrent : activez son interface web
  (Outils → Options → Interface web), puis indiquez son adresse, son identifiant et son mot de
  passe dans **Paramètres → Sources → Moteur torrent**, et **Tester la connexion**. Depuis le
  conteneur Docker, le qBittorrent du PC s'atteint par `http://host.docker.internal:8080` ;
  indiquez alors aussi le **dossier de la bibliothèque vu par qBittorrent** (par exemple
  `C:\Users\vous\Lumiere\media`), Lumière traduisant les chemins.

La clé reste sur le serveur : les liens `.torrent` de c411 l'embarquent et ne sont jamais
envoyés à l'interface, qui ne reçoit que l'empreinte, la taille et les seeders.

### Avec Docker

```bash
docker compose up -d --build
```

L'image contient Node.js et ffmpeg. Les données sont conservées dans `./data` et les
téléchargements dans `./media` (voir [`docker-compose.yml`](docker-compose.yml)).

### Essayer sans connexion : la démonstration

```bash
npm run build
npm run demo
```

Génère des vidéos d'exemple (films, séries, MKV multi-pistes, HEVC HDR, sous-titres…), lance
un faux service TMDB et deux fausses extensions Stremio (« Lumière démo » et « Miroir démo » :
liens qui expirent, réserve de liens limitée, fichiers en partie communs), puis l'application
sur <http://localhost:8484> avec une base dédiée (`data/demo`). `DEMO_MAX_CONNECTIONS=2 npm run
demo` limite les connexions simultanées à un même fichier, comme un hébergeur strict (pour
éprouver les positionnements du lecteur). Un faux 1fichier (compte premium, clé `demo`) et un
faux site de liens (avec des saisons complètes en .zip) servent les sites : ajoutez le site
`http://127.0.0.1:8585/site-demo/?q={titre}`. Un faux Torznab de c411 (clé `demo`) alimente
les lignes **C411** des fiches avec des releases fictives, et un faux qBittorrent les « télécharge »
(une vidéo de démonstration recopiée peu à peu).

---

## Configuration

La plupart des réglages se font dans l'interface (**Paramètres**), rangés en cinq onglets :

| Onglet                  | Contenu                                                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Général**             | Apparence du verre (propre à chaque appareil, avec aperçu), langues (audio, sous-titres, fiches), conversion vidéo, téléchargements (dossier, nombre, débit, qualité). |
| **Sources**             | D'où viennent les fichiers : extensions Stremio (liste ordonnée), sites (loadix.fun…), compte 1fichier premium et favori « Envoyer à Lumière ».                        |
| **Sous-titres et clés** | Sous-titres en ligne (extensions Stremio de sous-titres, OpenSubtitles.com) et clés d'API (TMDB), chacune avec son bouton de test.                                     |
| **Catalogue**           | État des sections films et séries, actualisation (automatique ou immédiate) depuis TMDB.                                                                               |
| **Système**             | Version, ffmpeg, espace disque, dossier des données.                                                                                                                   |

Les variables d'environnement définissent les valeurs de départ. Elles peuvent aussi être
placées dans un fichier `.env` à la racine du dépôt (copiez [`.env.example`](.env.example)) :

| Variable                             | Défaut                                            | Rôle                                                                                                                                                       |
| ------------------------------------ | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `HOST`                               | `127.0.0.1`                                       | Interface réseau. `0.0.0.0` pour accéder à Lumière depuis la TV, le téléphone…                                                                             |
| `PORT`                               | `8484`                                            | Port HTTP.                                                                                                                                                 |
| `DATA_DIR`                           | `./data`                                          | Base de données, caches (affiches, sous-titres).                                                                                                           |
| `MEDIA_DIR`                          | `<DATA_DIR>/media`                                | Dossier des téléchargements (modifiable dans l'interface).                                                                                                 |
| `TMDB_API_KEY`                       | —                                                 | Clé TMDB (v3) ou jeton d'accès (v4) : indispensable, le catalogue en vient.                                                                                |
| `STREMIO_ADDON_URLS`                 | `https://st.111477.xyz/manifest.json`             | Extensions Stremio qui fournissent les fichiers, par ordre de préférence, séparées par des virgules (`STREMIO_ADDON_URL` : ancien nom, une seule adresse). |
| `SUBTITLE_ADDON_URLS`                | `https://opensubtitles-v3.strem.io/manifest.json` | Extensions Stremio de sous-titres, séparées par des virgules (vide : aucune).                                                                              |
| `OPENSUBTITLES_API_KEY`              | —                                                 | Clé d'API OpenSubtitles.com (sous-titres faits pour le fichier exact).                                                                                     |
| `ONEFICHIER_API_KEY`                 | —                                                 | Clé d'API d'un compte 1fichier premium (liens des sources personnalisées).                                                                                 |
| `C411_API_KEY`                       | —                                                 | Clé d'API Torznab d'un compte c411 : ajoute c411 à la liste des sources des fiches (sans clé, source désactivée).                                          |
| `C411_API_URL`                       | `https://c411.org/api/torznab`                    | Adresse de l'API Torznab de c411.                                                                                                                          |
| `QBITTORRENT_URL`                    | —                                                 | qBittorrent externe (interface web) ; vide : celui que Lumière lance (aussi dans Paramètres).                                                              |
| `QBITTORRENT_USERNAME` / `_PASSWORD` | —                                                 | Identifiants de ce qBittorrent externe.                                                                                                                    |
| `QBITTORRENT_NOX_PATH`               | `qbittorrent-nox`                                 | qBittorrent lancé par Lumière (`off` : jamais). Inclus dans l'image Docker.                                                                                |
| `QBITTORRENT_WEBUI_PORT`             | `8999`                                            | Port local (127.0.0.1) de son interface web, réservée à Lumière.                                                                                           |
| `QBITTORRENT_PEER_PORT`              | `6881`                                            | Port des pairs BitTorrent (à ouvrir sur la box).                                                                                                           |
| `SITE_MIN_DURATION_SECONDS`          | `240`                                             | Sites de streaming : flux HLS plus courts ignorés (bandes-annonces, publicités).                                                                           |
| `SITE_MIN_FILE_MB`                   | `20`                                              | Sites de streaming : fichiers vidéo plus petits ignorés.                                                                                                   |
| `CHROMIUM_PATH`                      | auto                                              | Sites de streaming : Chromium pour les lecteurs en JavaScript (`off` pour s'en passer). `/usr/bin/chromium` dans l'image Docker.                           |
| `FFMPEG_PATH` / `FFPROBE_PATH`       | `ffmpeg` / `ffprobe`                              | Chemins des binaires s'ils ne sont pas dans le PATH.                                                                                                       |
| `LOG_LEVEL`                          | `info`                                            | `debug` pour diagnostiquer.                                                                                                                                |

> **Pourquoi des extensions Stremio ?** Le site a.111477.xyz impose une vérification Cloudflare
> que seul un vrai navigateur passe : Lumière ne le lit plus. Son extension Stremio
> (st.111477.xyz), comme les autres extensions, donne au contraire des liens faits pour les
> lecteurs vidéo. Lumière demande les liens à toutes les extensions configurées **au moment
> d'agir** : quand vous affichez les versions d'un film, à la lecture ou au téléchargement
> d'un épisode (la fiche et la liste des saisons viennent de TMDB). Les réponses de chaque extension sont gardées en
> base et réutilisées tant que l'hôte accepte le lien ; un fichier proposé par plusieurs
> extensions garde un seul chemin (reprise, bibliothèque), et l'extension suivante prend le
> relais si le lien de la première est refusé. Chez 111477, **chaque lien consomme un jeton**
> d'une réserve propre à votre adresse IP (50 jetons, un regagné toutes les 5 minutes) : réglez
> l'extension pour qu'elle propose peu de liens par titre. « Télécharger la saison » demande les
> épisodes un par un en arrière-plan et s'arrête proprement si la réserve est vide.

> **Accès depuis d'autres appareils** : lancez avec `HOST=0.0.0.0 npm start` (PowerShell :
> `$env:HOST="0.0.0.0"; npm start`) puis ouvrez `http://<ip-du-pc>:8484`. L'application n'a pas
> d'authentification : ne l'exposez pas directement sur Internet.

---

## Utilisation

- **Accueil** : reprise de lecture, films et séries populaires, contenu de la bibliothèque.
- **Films / Séries** : catalogue complet, filtres et tri ; cliquez sur une affiche pour la fiche.
- **Fiche** : « Lecture » (streaming ou copie locale), « Télécharger » (meilleure version selon
  vos préférences) ou choix d'une version précise ; pour une série, onglets de saisons,
  « Télécharger la saison » ou « Tout télécharger ». Chaque épisode a ses boutons « Lecture » et
  « Télécharger » (version préférée demandée aux extensions au moment voulu) et « Choisir une
  version » pour voir toutes celles qu'elles proposent.
- **Téléchargements** : pause, reprise, annulation, nouvel essai, historique.
- **Ma bibliothèque** : vos fichiers, lisibles hors ligne.

Raccourcis du lecteur :

| Touche         | Action                        | Touche  | Action             |
| -------------- | ----------------------------- | ------- | ------------------ |
| `Espace` / `K` | Lecture / pause               | `F`     | Plein écran        |
| `←` / `→`      | −10 s / +10 s (`Maj` : 30 s)  | `M`     | Couper le son      |
| `↑` / `↓`      | Volume                        | `N`     | Épisode suivant    |
| `G` / `H`      | Sous-titres −0,25 s / +0,25 s | `Échap` | Quitter le lecteur |

---

## Développement

```bash
npm install
npm run dev        # API (port 8484, rechargement à chaud) + interface Vite (http://localhost:5173)
```

| Commande                                              | Rôle                                                                                                                                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run build`                                       | Compile l'interface (Vite) puis le serveur (esbuild).                                                                                      |
| `npm start`                                           | Démarre le serveur de production (sert aussi l'interface compilée).                                                                        |
| `npm test`                                            | Tests unitaires et d'intégration du serveur et de l'interface (Vitest).                                                                    |
| `npm run typecheck`                                   | Vérification TypeScript de tous les paquets.                                                                                               |
| `npm run lint` / `npm run format`                     | ESLint / Prettier.                                                                                                                         |
| `npm run check`                                       | Types + lint + tests.                                                                                                                      |
| `npm run demo:media`                                  | (Re)génère les vidéos et affiches de démonstration.                                                                                        |
| `npm run demo`                                        | Démonstration complète hors ligne.                                                                                                         |
| `npm run diagnose -- [--extension=URL…] [--film=tt…]` | Teste chaque extension Stremio (manifeste, liens d'un film, lecture des premiers octets), celles des Paramètres par défaut ; puis conclut. |

Structure du dépôt :

```
apps/server         API Fastify, catalogue, téléchargements, lecture (TypeScript)
apps/web            interface React + Vite + Tailwind CSS
packages/shared     types partagés entre serveur et interface (contrats d'API)
tools/demo-source   démonstration hors ligne (vidéos ffmpeg, faux TMDB, fausses extensions Stremio et de sous-titres)
docs/               architecture, design system et captures d'écran
```

Les choix techniques sont détaillés dans **[CHOIX_TECHNIQUES.md](CHOIX_TECHNIQUES.md)**,
l'architecture dans **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** et le design system
Liquid Glass dans **[docs/DESIGN.md](docs/DESIGN.md)**.

---

## Dépannage

| Symptôme                                                       | Piste                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Le catalogue reste vide                                        | Le catalogue vient de TMDB : ajoutez une clé TMDB (**Paramètres → Sous-titres et clés**), puis **Catalogue → Actualiser maintenant**.                                                                                                                                          |
| « Lien de l'extension injoignable » / lien refusé (403)        | Lancez `npm run diagnose` pour vérifier chaque extension depuis votre machine (manifeste, liens, lecture) et joignez le rapport à votre signalement. Ajouter une seconde extension donne un lien de secours pour les fichiers qu'elles ont en commun.                          |
| « L'extension a atteint sa limite de liens »                   | La réserve de liens de votre adresse IP est vide (chez 111477 : un lien regagné toutes les 5 minutes). Patientez, et réglez l'extension sur [st.111477.xyz](https://st.111477.xyz/) pour qu'elle propose moins de liens par titre. Les liens déjà obtenus restent utilisables. |
| « Extension Stremio injoignable » / « manifest.json invalide » | Vérifiez l'adresse dans **Paramètres → Sources** (bouton « Tester » de l'extension) : collez le lien d'installation complet, configuration comprise.                                                                                                                           |
| « Aucune extension ne propose ce film »                        | Aucune extension ne propose de fichier pour ce titre pour l'instant (nouvel essai au prochain affichage des versions) : ajoutez-en une autre, ou un site, dans **Paramètres → Sources**.                                                                                       |
| Un ancien téléchargement en file affiche « ancienne source »   | Il visait un fichier du site, qui n'est plus lu : supprimez-le et relancez le téléchargement depuis la fiche du titre (les fichiers déjà téléchargés restent dans la bibliothèque).                                                                                            |
| Une vidéo ne se lance pas                                      | Vérifiez que ffmpeg est détecté (**Paramètres → Système**). Le lecteur bascule automatiquement en conversion en cas d'échec.                                                                                                                                                   |
| Pas d'affiches                                                 | Ajoutez/testez la clé TMDB dans les paramètres.                                                                                                                                                                                                                                |
| Défilement saccadé                                             | **Paramètres → Général → Apparence** : désactivez la réfraction ou choisissez « Teinté » ou « Opaque » (la réfraction se coupe d'elle-même si l'affichage saccade).                                                                                                            |
| Pas d'effet de réfraction                                      | Normal hors Chrome, Edge, Brave ou Opera : Safari et Firefox affichent un verre dépoli.                                                                                                                                                                                        |
| « Le port 8484 est déjà utilisé »                              | `PORT=8585 npm start`                                                                                                                                                                                                                                                          |

---

## Avertissement

Lumière est un outil générique de navigation et de téléchargement pour des index HTTP.
Utilisez-le uniquement pour des contenus que vous avez le droit de télécharger et de
visionner, dans le respect de la législation de votre pays.
