# ELA — MVP

Plateforme de lead generation automobile pour garages et PME.
Import de leads → enrichment → qualification → campagnes email/SMS → validation humaine → CRM Kanban.

**Offer : 500 €/mois. MVP centré sur le premier client payant.**

---

## Architecture courte

```
┌─────────────────────────────────────────────────────────────┐
│                      Fastify API (Node.js)                   │
│  /api/v1/leads  /campaigns  /drafts  /interactions           │
│  /opportunities  /jobs                                              │
└──────────────────────┬──────────────────────────────────────┘
                       │
         ┌─────────────┼─────────────┐
         ▼             ▼             ▼
   ┌─────────┐   ┌─────────┐   ┌──────────┐
   │PostgreSQL│   │  Jobs   │   │   LLM    │
   │ (Prisma) │   │ (async) │   │ Adapter  │
   └─────────┘   └─────────┘   └────┬─────┘
                                     │
                          ┌──────────┴──────────┐
                          ▼                     ▼
                   ┌─────────────┐       ┌──────────────┐
                   │   Ollama    │       │  Fallback    │
                   │  Qwen2.5    │       │ déterministe │
                   └─────────────┘       └──────────────┘
```

### Flux nominal

```
POST /leads                          → Lead créé (PII chiffrées) + job ENRICH_LEAD (202)
   → Job enrichit via LLM (PII pseudonymisées)
POST /campaigns                      → Campagne créée
POST /campaigns/:id/generate-drafts  → Job GENERE_DRAFT → Drafts PENDING_APPROVAL (202)
GET  /drafts/pending                 → Liste des brouillons à valider
POST /drafts/:id/approve             → Validation humaine obligatoire
POST /campaigns/:id/launch           → Vérifications → Job LAUNCH_CAMPAIGN (202)
   → Jobs SEND_MESSAGE (simulation d'envoi)
POST /interactions                   → Réponse enregistrée → Opportunity CONTACTED
GET  /opportunities                  → Vue Kanban CRM (6 étapes)
```

### Règles de sécurité intégrées

| Règle | Implémentation |
|-------|----------------|
| Validation humaine obligatoire | Draft `PENDING_APPROVAL` → `APPROVED` avant tout envoi |
| Pseudonymisation PII avant LLM | `pseudonymizeText()` dans `@ela/llm` |
| Chiffrement au repos | AES-256-GCM sur les champs PII |
| Plafonds d'envoi | `MAX_EMAILS_PER_DAY`, `MAX_SMS_PER_DAY` |
| Idempotence | Clé d'idempotence unique sur Job et Draft |
| RGPD | `DELETE /leads/:id` anonymise, audit loggé |
| Pas d'achat autonome | Exclu du MVP |
| Pas de secret dans Git | `.env.example` uniquement |

---

## Stack

- **Node.js 20** + **Fastify 4** (API)
- **Prisma 5** + **PostgreSQL 16** (source de vérité)
- **Ollama** + **Qwen2.5** (LLM local principal)
- **Adaptateur LLM unique** avec fallback déterministe
- **Vitest** (tests)
- **GitHub Actions** (CI/CD)
- **Docker Compose** (PostgreSQL + Ollama local)

### Exclusions assumées du MVP

Neo4j, EventBus multi-rail, UOF public, OmniscientStore, Recursive Schema Bus,
RLFT, orchestration récursive, achats autonomes, NVIDIA NeMo/NIM (option future).

---

## Installation locale

### Prérequis

- Node.js ≥ 20
- Docker & Docker Compose
- (Optionnel) Ollama installé nativement

### Démarrage

```bash
# 1. Cloner et installer
git clone <repo>
cd ELA
npm install

# 2. Configuration
cp .env.example .env
# Éditer .env avec vos valeurs (ENCRYPTION_KEY, PII_HMAC_KEY)
# Générer les clés :
#   openssl rand -hex 32   # pour ENCRYPTION_KEY
#   openssl rand -hex 16   # pour PII_HMAC_KEY

# 3. Démarrer PostgreSQL et Ollama
 docker-compose up -d

# 4. Pull du modèle Qwen (première fois, ~4.9GB)
docker exec -it ela-ollama ollama pull qwen2.5:latest

# 5. Générer le client Prisma et push le schema
npm run db:generate
npm run db:push

# 6. Démarrer l'API
npm run dev
```

L'API est disponible sur http://localhost:3000.

### Sans Ollama (fallback déterministe)

Le MVP fonctionne même sans Ollama. L'adaptateur bascule automatiquement
sur un fallback déterministe quand Ollama est indisponible.
Assurez-vous que `LLM_FALLBACK_ENABLED=true` dans `.env`.

---

## API Reference

### Leads

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| POST | `/api/v1/leads` | Importer un lead (PII chiffrées) |
| GET | `/api/v1/leads` | Liste des leads (sans PII) |
| GET | `/api/v1/leads/:id` | Détail d'un lead (PII déchiffrées) |
| POST | `/api/v1/leads/:id/enrich` | Déclencher l'enrichissement (202) |
| DELETE | `/api/v1/leads/:id` | Anonymiser un lead (RGPD) |

### Campagnes

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| POST | `/api/v1/campaigns` | Créer une campagne |
| GET | `/api/v1/campaigns` | Liste des campagnes |
| GET | `/api/v1/campaigns/:id` | Détail d'une campagne |
| POST | `/api/v1/campaigns/:id/generate-drafts` | Générer les brouillons (202) |
| POST | `/api/v1/campaigns/:id/launch` | Lancer la campagne (202) |

### Brouillons (validation humaine)

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| GET | `/api/v1/drafts/pending` | Brouillons en attente d'approbation |
| GET | `/api/v1/drafts/:id` | Détail d'un brouillon |
| POST | `/api/v1/drafts/:id/approve` | Approuver un brouillon |
| POST | `/api/v1/drafts/:id/reject` | Rejeter un brouillon |

### Interactions

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| POST | `/api/v1/interactions` | Enregistrer une interaction |
| GET | `/api/v1/interactions?leadId=` | Historique d'un lead |

### Opportunités (CRM Kanban)

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| GET | `/api/v1/opportunities` | Vue Kanban groupée par étape |
| GET | `/api/v1/opportunities/:id` | Détail d'une opportunité |
| POST | `/api/v1/opportunities` | Créer une opportunité |
| PATCH | `/api/v1/opportunities/:id/stage` | Changer l'étape CRM |

### Jobs

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| GET | `/api/v1/jobs/:id` | Statut d'un job async |
| GET | `/api/v1/jobs` | Liste des jobs |

### Chat (widget dashboard)

| Méthode | Endpoint | Description |
|---------|----------|-------------|
| POST | `/api/v1/chat` | Proxy vers ton service IA (clé côté serveur) |
| GET | `/api/v1/chat/status` | Vérifie si le service IA est configuré |

Pour activer le chat, configure dans `.env` :
```
AI_SERVICE_URL=https://api.ton-service-ia.com/v1/chat/completions
AI_SERVICE_API_KEY=ta-cle-secrete
AI_SERVICE_MODEL=ton-modele
```
La clé API n'est jamais exposée dans le frontend GitHub Pages — elle reste côté serveur.

### Étapes CRM (Kanban)

```
NEW → CONTACTED → QUALIFIED → APPOINTMENT_SET → WON
  │           │           │              │
  └───────────┴───────────┴──────────────┴→ LOST
```

Transitions invalides retournent `409 Conflict`.

---

## Modèles de données (Prisma)

| Modèle | Rôle |
|--------|------|
| `Lead` | Lead importé, PII chiffrées, pseudonyme |
| `Campaign` | Campagne email/SMS |
| `CampaignLead` | Table de jointure Campagne ↔ Lead |
| `Draft` | Brouillon généré, statut `PENDING_APPROVAL` |
| `Interaction` | Trace d'une interaction (envoi, ouverture, réponse) |
| `Opportunity` | Opportunité CRM avec étape Kanban |
| `Job` | Tâche asynchrone avec idempotence |
| `AuditEvent` | Journal d'audit RGPD |

---

## Tests

```bash
# Tests unitaires @ela/llm (crypto, pseudonymisation, fallback)
npm test --workspace=@ela/llm

# Tests d'intégration API (nécessite PostgreSQL)
docker-compose up -d postgres
npm run db:push
npm test --workspace=@ela/api
```

### Critères d'acceptation

- [x] Import d'un lead avec PII chiffrées en base
- [x] Pseudonymisation des PII avant tout appel LLM
- [x] Génération de brouillon en statut `PENDING_APPROVAL`
- [x] Approval humain obligatoire avant envoi (409 si non approved)
- [x] Vérification du consentement avant envoi
- [x] Plafonds d'envoi quotidiens appliqués
- [x] Idempotence sur les actions sensibles (même clé → même résultat)
- [x] Jobs asynchrones avec retour 202 + polling via `/jobs/:id`
- [x] Enregistrement d interaction → mise à jour automatique du CRM
- [x] Anonymisation RGPD d un lead avec audit log
- [x] Fallback déterministe si Ollama indisponible
- [x] Aucun secret dans le dépôt Git

---

## Configuration

Voir [.env.example](./.env.example) pour toutes les variables.

### Variables critiques

| Variable | Description | Exemple |
|----------|-------------|---------|
| `DATABASE_URL` | URL PostgreSQL | `postgresql://ela:ela@localhost:5432/ela` |
| `ENCRYPTION_KEY` | Clé AES-256 (64 hex) | `openssl rand -hex 32` |
| `PII_HMAC_KEY` | Clé HMAC pseudonymisation | `openssl rand -hex 16` |
| `OLLAMA_BASE_URL` | URL Ollama | `http://localhost:11434` |
| `OLLAMA_MODEL` | Modèle Qwen | `qwen2.5:latest` |
| `LLM_FALLBACK_ENABLED` | Fallback si Ollama down | `true` |
| `MAX_EMAILS_PER_DAY` | Plafond email/jour | `50` |
| `MAX_SMS_PER_DAY` | Plafond SMS/jour | `20` |

---

## Frontend (GitHub Pages)

Un dashboard statique est disponible dans `front/` :

- **Leads** : liste des leads importés + formulaire d'import
- **Validation** : brouillons en attente avec boutons Approuver/Rejeter
- **CRM** : vue Kanban des opportunités
- **💬 Chat** : widget assistant branché sur ton service IA via `/api/v1/chat`

### Déploiement GitHub Pages

1. Pousse le code sur `main`
2. Va dans **Settings > Pages** de ton repo GitHub
3. Source : **GitHub Actions**
4. Le workflow `.github/workflows/pages.yml` se déploie automatiquement

Pour pointer le front vers ton API en production, modifie l'URL dans le workflow
ou surcharge `window.ELA_API_URL` dans `front/config.js`.

### Développement local du front

```bash
# Terminal 1 : API
npm run dev

# Terminal 2 : serveur statique pour le front
cd front && python3 -m http.server 8080
# Ouvre http://localhost:8080
```

## Feuille de route (post-MVP)

1. **Intégration envoi réel** : brancher un provider email (Resend, Postmark) et SMS (Twilio)
2. **Authentification** : JWT + rôles (admin, validateur)
3. **Dashboard** : UI React pour le validation des brouillons et le Kanban
4. **Webhooks** : réception des événements email (ouverture, clic, reply)
5. **NVIDIA NIM** : si besoin concret d'un modèle plus puissant derrière le même adaptateur
6. **Multi-tenant** : isolation des données par garage/PME

---

## License

Proprietary — MVP ELA
