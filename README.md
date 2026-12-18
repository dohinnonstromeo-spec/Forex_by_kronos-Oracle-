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
ADMIN_TOKEN=une_phrase_secrete_longue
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

## Console d’administration

La console unique est disponible sur `/admin-console`. Elle regroupe le tableau de bord et le coupe-circuit, les membres et le Premium, les demandes auto-trade, le registre de contenu, les licences MT5, les paiements en lecture seule, les réglages non secrets et le journal d’audit.

### Mise en service

1. Définissez un `ADMIN_TOKEN` long et aléatoire dans l’environnement du service. C’est un accès de secours avec les droits super-admin; toute mutation faite avec ce jeton apparaît sous `ADMIN_TOKEN (secours)` dans l’audit.
2. Créez un compte depuis `/signup`, puis récupérez son identifiant dans `GET /api/admin/members` en vous authentifiant avec le jeton de secours.
3. Attribuez-lui le rôle `super_admin` via `POST /api/admin/members/role` avec `{ "userId": "…", "role": "super_admin" }`. L’attribution révoque ses sessions existantes : reconnectez-vous ensuite.
4. Connectez-vous à la console avec le compte admin. Une session admin expire après huit heures.
5. Dans Réglages, configurez le TOTP avec une application d’authentification. La clé TOTP est chiffrée au repos. En production, définissez aussi `ADMIN_TOTP_ENCRYPTION_KEY` comme secret aléatoire dédié d’au moins 32 caractères; ne le commitez jamais.

### Rôles

- `super_admin` : accès complet et gestion des rôles.
- `support` : lecture et actions opérationnelles, dont Premium, pause, auto-trade, contenu et licences.
- `lecture_seule` : consultation des membres, états, paiements et audit, sans mutation.

Les rôles hérités `admin` sont traités comme `super_admin`. Les endpoints admin appliquent leur niveau d’accès côté serveur; masquer un bouton dans le navigateur ne constitue jamais une autorisation.

### Sécurité et journal

Les API admin ont des en-têtes `no-store`, une limitation de débit et une session courte. L’export CSV du journal échappe les champs pour limiter les formules tableur. Les paiements affichés dans la console sont en lecture seule; leur validation reste dans le flux serveur déjà existant.

Les visiteurs anonymes et les comptes free restent limités par les quotas journaliers. Les comptes Premium/admin conservent les droits définis par le service.
Quotas configurables:

```env
VISITOR_DAILY_ANALYSES=1
VISITOR_DAILY_CHAT=5
VISITOR_DAILY_DETECTIONS=2
FREE_DAILY_ANALYSES=3
FREE_DAILY_CHAT=25
FREE_DAILY_DETECTIONS=8
```

## Surveillance externe

`GET /api/health` est un endpoint léger de liveness : il renvoie un statut HTTP 200 et un état minimal des providers, sans détails de base de données, caches ni informations d'apprentissage. Utilise cette URL pour vérifier que Render répond; `GET /api/ready` reste le contrôle plus strict qui confirme que le schéma relationnel est prêt.

Pour brancher UptimeRobot, crée un moniteur HTTP(s) sur `https://<ton-domaine>/api/health`, attends un code 2xx, puis associe un contact d'alerte (courriel ou intégration disponible dans ton compte). Choisis un intervalle compatible avec ton offre et vérifie le moniteur après le premier déploiement. Une alerte liveness confirme seulement que le serveur répond : ajoute un second moniteur sur `/api/ready` si tu veux être averti lorsque le stockage n'est pas prêt.

Les erreurs HTTP non gérées sont consignées en JSON avec l'heure, l'événement, le statut et le type d'erreur. Le message, la pile, les en-têtes, les URL et le corps de requête sont volontairement absents pour éviter d'écrire des secrets dans les logs. Configure les alertes de disponibilité dans UptimeRobot et consulte les journaux Render lors d'une alerte; ne copie pas les secrets dans les règles d'alerte.

### Durcissements récents

- Les nouveaux mots de passe utilisent PBKDF2-SHA256 à 600 000 itérations. Les anciens formats `pbkdf2_sha256$itérations$sel$hash` restent acceptés et sont migrés après une connexion réussie.
- Les webhooks de paiement sont vérifiés par HMAC avant lecture, valident montant et devise sur la commande serveur, et bloquent la réutilisation d'une même référence de transaction entre commandes.
- Les contenus riches du CMS sont filtrés par liste blanche côté serveur avant publication.
- La pause globale bloque les confirmations et les schedulers swing et scalp; les gardes de plafond et de risque existantes continuent de s'appliquer.
- Les helpers HTTP, le calcul des règles de sécurité trading et les fonctions cryptographiques d'authentification sont testés à partir de leurs modules de production.
