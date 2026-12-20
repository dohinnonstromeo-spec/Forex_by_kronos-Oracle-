# Oracle Forex mirror

Site miroir local de `heed-my-guide.lovable.app`, avec HTML SSR, CSS compilee et bundles JavaScript en local.

## Lancer

```sh
node server.mjs
```

Puis ouvrir:

```txt
http://127.0.0.1:4174/#signaux
```

## APIs

Variables attendues dans `secret.dev`:

```env
GROQ_KEY=...
GROQ_MODEL=llama-3.3-70b-versatile
GROQ_VISION_MODEL=qwen/qwen3.6-27b
TWELVE_DATA_API_KEY=...
FINNHUB_API_KEY=...
NEWS_API_KEY=...
DATABASE_URL=postgres://...
ALLOW_DEMO_TRADING_WITHOUT_CALENDAR=false
DEMO_NEWS_FALLBACK_MAX_RISK_PERCENT=0.25
AUTO_ALLOW_PYRAMIDING=false
AUTO_CONSECUTIVE_LOSS_LIMIT=3
AUTO_LOSS_COOLDOWN_MINUTES=360
DATABASE_SSL_REJECT_UNAUTHORIZED=false  # developpement uniquement; ignore en production
SUPABASE_URL=https://PROJECT_REF.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...
SUPABASE_STATE_TABLE=oracle_app_state
SUPABASE_TIMEOUT_MS=5000
ADMIN_TOKEN=phrase_secrete_facultative
ADMIN_2FA_ENCRYPTION_KEY=secret_aleatoire_32_caracteres_minimum
PUBLIC_ORIGIN=https://forex-by-kronos-oracle.onrender.com
RESEND_API_KEY=re_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
RESEND_FROM=Oracle Forex <noreply@domaine-verifie.example>
BROKER_CREDENTIALS_ENCRYPTION_KEY=genere_un_secret_aleatoire_d_au_moins_32_caracteres
BROKER_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS=ancienne_cle_pendant_une_rotation
BROKER_CREDENTIALS_ENCRYPTION_REQUIRED=true
VAPID_PUBLIC_KEY=cle_publique_web_push
VAPID_PRIVATE_KEY=cle_privee_web_push
VAPID_SUBJECT=mailto:adresse-de-contact@domaine.example
```

Le navigateur appelle seulement `/api/...`; les clés restent côté serveur local.

Les jetons MetaApi des utilisateurs sont chiffrés au repos avec AES-256-GCM lorsque BROKER_CREDENTIALS_ENCRYPTION_KEY est configurée. En production, le mode obligatoire est actif par défaut : sans cette clé, une nouvelle connexion broker est refusée plutôt que d'enregistrer un secret en clair. Les anciennes valeurs sont relues pour assurer la migration puis rechiffrées automatiquement. Conserver cette clé dans le gestionnaire de secrets de l'hébergeur et hors du dépôt. Pendant une rotation, renseigner la nouvelle clé dans BROKER_CREDENTIALS_ENCRYPTION_KEY et l'ancienne dans BROKER_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS. Le serveur relit puis rechiffre automatiquement les valeurs encore protégées par l'ancienne clé. Après vérification, retirer la variable PREVIOUS. Conserver ces clés dans le gestionnaire de secrets de l'hébergeur et hors du dépôt.

## Configuration Render et vérification

Dans Render, renseigner ces variables dans l'environnement du service web, sans les committer dans Git :

- `DATABASE_URL` : URL de la base Neon active.
- `BROKER_CREDENTIALS_ENCRYPTION_KEY` : secret aléatoire d'au moins 32 caractères. Sans lui, les nouvelles connexions broker sont bloquées en production.
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` et `VAPID_SUBJECT` : nécessaires pour activer les notifications push mobiles. La clé privée reste uniquement côté serveur.

Après chaque remplacement de base ou modification d'environnement :

1. Attendre que `/api/ready` réponde avec `ok: true`.
2. Ouvrir le centre d'état du tableau de bord et vérifier Neon, le broker et le robot.
3. Autoriser les notifications dans le navigateur, puis utiliser `Tester sur cet appareil`.
4. Vérifier le compte broker en mode démo avant toute activation réelle.

Le centre d'état affiche le dernier motif connu du robot et la prochaine vérification. Ce diagnostic en mémoire est volontairement sans écriture à chaque cycle afin de ne pas consommer inutilement le quota Neon ; il repart de zéro après un redémarrage et indique alors clairement qu'aucun cycle n'a encore été observé.

Table Supabase attendue pour la persistance serveur:

```sql
create table if not exists public.oracle_app_state (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
```

Le serveur accepte aussi les cles en rotation:

```env
GROQ_KEY_1=...
GROQ_KEY_2=...
TWELVE_DATA_API_KEY_1=...
TWELVE_DATA_API_KEY_2=...
ALPHA_VANTAGE_API_KEY_1=...
FINNHUB_API_KEY_1=...
MARKETAUX_API_KEY_1=...
EXCHANGERATE_API_KEY_1=...
```

Voir l'état des rotations avec :

```txt
http://127.0.0.1:4174/api/provider-status
```

## Sauvegarde et restauration

L'état serveur (comptes, historique d'apprentissage, cache marché) vit dans la table Postgres `oracle_app_state` (`DATABASE_URL`), avec un fallback local `data/*.json` si Postgres est injoignable. Ce fallback n'est jamais resynchronisé vers Postgres une fois qu'il revient en ligne, et sur la plupart des hébergeurs le disque est éphémère entre deux déploiements - sans sauvegarde indépendante, une panne Postgres mal synchronisée avec un redéploiement peut faire perdre des données de façon définitive.

Sauvegarder (écrit un fichier horodaté dans `backups/`, ignoré par git) :

```sh
node scripts/backup.mjs
```

À planifier régulièrement (cron système, Render Cron Job, GitHub Actions sur un schedule) et à copier hors de la machine qui héberge la base - une sauvegarde qui reste sur le même disque que la base n'est pas une vraie sauvegarde.

Restaurer (dry-run par defaut, n'ecrit rien sans `--confirm`):

```sh
node scripts/restore.mjs --file backups/backup-2026-08-06T12-00-00-000Z.json
node scripts/restore.mjs --file backups/backup-2026-08-06T12-00-00-000Z.json --confirm
```

## Integration continue

`.github/workflows/ci.yml` vérifie la syntaxe de `server.mjs` et de `scripts/*.mjs`, puis démarre le serveur sans aucune clé API configurée (le chemin dégradé exact que traverse un dépôt fraîchement cloné ou une production partiellement en panne) et interroge `/`, `/api/health`, `/api/signals` et `/api/analyze-chart` pour vérifier qu'il répond sans planter.

## Campagnes saisonnières

Le bandeau saisonnier public est chargé uniquement sur l'accueil et la page de licence SMC depuis `assets/seasonal-hero.css` et `assets/seasonal-hero.js`. Il consomme `GET /api/campaigns/active` (réponse publique limitée à la campagne en cours, cache 60 secondes) et le catalogue `GET /api/catalog`. Une remise affichée dans le catalogue n'est renvoyée que si sa promotion automatique active est liée à la campagne active et sera appliquée au checkout. La table `campaigns` est créée par la migration de schéma des paiements; son interface de gestion est dans le module Campagnes du Command Center.

## Accueil professionnel

L'accueil utilise `assets/home-pro.css` et `assets/home-pro.js` (JavaScript externe compatible avec la CSP). `docs/HOME_PRO.html` conserve les blocs source fournis pour la méthode, les offres, la transparence, les avis, le contact et le bouton mobile. Le prix SMC affiché sur l'accueil est lu depuis le catalogue de paiement, comme le montant réellement facturé.

Les textes marqués `data-cms` sont déclarés dans `SITE_CONTENT_REGISTRY` et modifiables dans Contenu du site. `contact.whatsapp`, `contact.email`, `contact.name` et `contact.role` sont vides par défaut. Le pied de page masque le lien email tant qu'une adresse valide n'a pas été saisie.

Les avis sont stockés dans `testimonials`. La route publique `GET /api/testimonials` ne renvoie que `name`, `detail` et `text` pour les avis à la fois consentis et publiés; elle est mise en cache 60 secondes. La gestion admin protégée par la permission `contenu` utilise `GET /api/admin/v2/testimonials`, `POST /api/admin/v2/testimonials/save`, `POST /api/admin/v2/testimonials/publish` et `POST /api/admin/v2/testimonials/delete`. Publier un avis sans consentement est refusé et chaque mutation est auditée.

Les statistiques de réussite de l'accueil sont accessibles via `/api/performance?audience=homepage` uniquement à partir de 30 signaux clôturés par défaut. `PUBLIC_STATS_MIN_SAMPLE` permet de régler ce seuil entre 1 et 10 000. En dessous, la réponse ne contient ni taux, ni nombre de signaux, ni courbe; le bloc « Résultats en cours d'audit » reste affiché. Le tableau de bord authentifié continue d'utiliser `/api/performance` et conserve ses données complètes.

## Command Center (administration)

La console admin est disponible sur `/command-center/`. Elle rassemble les membres, la finance, les licences, le contenu, les thèmes, le robot, l'équipe et l'état des sauvegardes. La page exige une session administrateur et reste exclue de l'indexation.

### Créer le premier super administrateur

1. Définissez `ADMIN_2FA_ENCRYPTION_KEY` dans `secret.dev` en local ou dans le gestionnaire de secrets de Render. Utilisez une valeur aléatoire d'au moins 32 caractères et conservez-la hors du dépôt.
2. Dans un terminal interactif, exécutez `node scripts/create-admin.mjs --email admin@exemple.com`. Le script demande le nom et le mot de passe masqué; le mot de passe n'est ni passé dans la commande ni écrit dans le dépôt. Si le compte existe déjà, le script le promeut en super administrateur.
3. Connectez-vous via `/admin/login`, puis activez la 2FA TOTP dans la console. Un super administrateur doit avoir la 2FA activée pour gérer l'équipe et autoriser le trading réel.

Si le compte existe mais que son mot de passe est refusé, exécutez `node scripts/create-admin.mjs --email admin@exemple.com --reset-password`. Le nouveau mot de passe est saisi de façon masquée, réactive le compte et ne désactive pas une 2FA déjà configurée. Vérifiez que `DATABASE_URL` pointe vers la même base persistante que Render; sans cette variable, le script agit uniquement sur la base SQLite locale.

### Rôles et sécurité

- `super_admin` : toutes les permissions; 2FA obligatoire pour l'équipe et le trading réel.
- `admin` : administration générale sans gestion d'équipe ni autorisation live.
- `support` : membres et licences.
- `finance` : paiements, commandes et catalogue.
- `contenu` : contenu du site et thèmes.
- `lecture_seule` : tableau de bord réduit et lecture de ses propres sessions; pas d'accès à l'équipe, aux sauvegardes, aux commandes ni aux fichiers de configuration des licences.

`ADMIN_TOKEN` est un accès API de secours, il n'ouvre pas la console et ne peut pas autoriser le trading réel. Définissez `ADMIN_TOKEN_DISABLED=1` pour le désactiver. N'inscrivez aucune valeur secrète dans le dépôt.

### Variables d'environnement admin

- `ADMIN_2FA_ENCRYPTION_KEY` : nouvelle clé aléatoire dédiée au chiffrement des secrets TOTP, 32 caractères minimum; différente de toute clé broker et conservée dans Render. Ne la changez pas sans procédure de rotation, sinon les secrets 2FA existants ne pourront plus être déchiffrés.
- `ADMIN_TOKEN` : facultatif, accès API de secours.
- `ADMIN_TOKEN_DISABLED=1` : désactive cet accès de secours.
- `DATABASE_URL` : base persistante partagée par les sessions admin, les journaux et les sauvegardes.
- `BACKUP_DIR` : facultatif, dossier de sortie local pour `scripts/backup.mjs`.

Sur Render, définissez `ADMIN_2FA_ENCRYPTION_KEY` avant de créer ou d'activer les comptes admin. Une fois les comptes vérifiés, définissez `ADMIN_TOKEN_DISABLED=1`. Les connexions sont limitées à 20 tentatives par email et par fenêtre de 15 minutes, indépendamment de l'adresse IP, avec une limite supplémentaire de 8 tentatives par paire IP/email. Pour l'adresse IP, l'application utilise `CF-Connecting-IP` de l'entrée publique Render et ignore `X-Forwarded-For`, dont l'adresse de gauche peut être fournie par le client. Les requêtes privées qui contournent Cloudflare retombent sur l'adresse de socket; la limite par email reste indépendante de l'IP.

### Structure du code admin

- `admin/index.html` et `admin/ui/` : interface de la console; JavaScript externe compatible avec `script-src 'self'`.
- `admin/security.mjs` : sessions, permissions, 2FA, équipe et notifications admin.
- `admin/permissions.mjs` : matrice des rôles et permissions.
- `admin-audit.mjs` : journal d'audit commun.
- `admin/*.mjs` : logique serveur découpée par domaine.

### Sauvegardes

Planifiez `node scripts/backup.mjs` avec un Render Cron Job ou un autre ordonnanceur et copiez les fichiers hors de l'hébergeur. Render utilise un disque éphémère pour le service web; une copie qui y reste ne protège pas les données d'un redéploiement. L'onglet Sauvegardes de la console lit `backup_log` et signale l'absence de réussite récente. La console ne restaure pas de sauvegarde; utilisez `scripts/restore.mjs` après vérification de l'archive.
Quotas configurables:

```env
VISITOR_DAILY_ANALYSES=1
VISITOR_DAILY_CHAT=5
VISITOR_DAILY_DETECTIONS=2
FREE_DAILY_ANALYSES=3
FREE_DAILY_CHAT=25
FREE_DAILY_DETECTIONS=8
```

## Paiement iKeePay inline

Le mode actuel `PAYMENT_PROVIDER=ikeepay` reste disponible. `PAYMENT_PROVIDER=ikeepay_inline` conserve le prix catalogue en XOF et calcule un montant USD à partir du cours de référence USD/XOF publié par la BCEAO (`/api/currency/usd-xof`). Le cours est mis en cache une heure; un taux publié depuis plus de cinq jours est refusé pour un nouveau paiement. Le serveur arrondit le montant demandé en USD au centime le plus proche. Le frontend réutilise le même endpoint pour présenter le FCFA en premier puis son équivalent indicatif en USD. Si le taux ne répond pas, le prix XOF reste visible, l'équivalent est signalé indisponible et aucun checkout n'est créé.

Dans Render, définissez `PAYMENT_PROVIDER=ikeepay_inline`, `IKEEPAY_PUBLIC_KEY` et un `IKEEPAY_WEBHOOK_TOKEN` aléatoire conservé comme secret. Dans le tableau de bord iKeePay, renseignez le webhook `https://<votre-domaine>/api/payments/webhook?k=<IKEEPAY_WEBHOOK_TOKEN>`. Si iKeePay fournit une signature, définissez aussi `IKEEPAY_WEBHOOK_SECRET` et, au besoin, `IKEEPAY_WEBHOOK_SIGNATURE_HEADER` : quand jeton et signature sont configurés, le serveur vérifie les deux. Le catalogue doit rester en XOF. Aucun endpoint, format de paramètres ou support iframe iKeePay n'est considéré comme officiellement validé par ce code : la page publique iKeePay décrit son API sans publier le contrat technique détaillé, qui doit être confirmé dans le tableau de bord marchand ou auprès de leur support. La clé publique requise par le mode inline peut aussi être liée aux devises autorisées pour ce marchand.

Chaque nouvelle commande enregistre durablement son prix commercial XOF, le montant USD envoyé, la devise, le taux BCEAO, sa source et sa date. Les commandes historiques ne sont pas recalculées ni modifiées. Le webhook doit être authentifié, indiquer USD et correspondre au montant USD enregistré au centime près; une information absente ou différente place la commande en vérification sans livraison. Une confirmation du navigateur ne livre jamais. La page `/paiement?ref=...` affiche le statut et l'interroge toutes les six secondes pendant l'attente. Les journaux checkout/webhook ne contiennent pas de clé publique ni d'adresse email; les corps JSON reçus du webhook masquent les champs ressemblant à des secrets ou des données personnelles.

`verifyTransaction()` est volontairement désactivée : le serveur ne contacte pas d'API de vérification iKeePay tant que son endpoint officiel n'est pas connu.
