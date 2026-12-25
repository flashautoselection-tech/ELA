# Architecture ELA — MVP

## Décisions structurantes

### 1. Monorepo npm workspaces

```
ELA/
├── apps/api/          # Fastify API
├── packages/
│   ├── prisma/        # Schema + client Prisma
│   └── llm/           # Adaptateur LLM + crypto + pseudonymisation
├── docker-compose.yml # PostgreSQL + Ollama local
└── .github/workflows/ # CI GitHub Actions
```

**Pourquoi** : isolation claire des responsabilités, versions partagées,
déploiement indépendant possible.

### 2. Adaptateur LLM unique avec fallback

```
CompositeLLMAdapter
├── primaire : OllamaAdapter (Qwen2.5 via /api/chat)
└── fallback : FallbackAdapter (déterministe, toujours disponible)
```

**Pourquoi** : le workflow ne doit jamais bloquer si Ollama est indisponible.
Le fallback génère des brouillons basiques mais fonctionnels.
NVIDIA NIM sera branché derrière la même interface si besoin.

### 3. Pseudonymisation avant LLM

```
Lead (PII chiffrées en DB)
  → pseudonymizeText() → [PRENOM_a1b2c3], [EMAIL_d4e5f6]
  → LLM (ne voit que des pseudonymes)
  → Draft.bodyPseudonymized stocké
  → Approval humain voit le pseudonymisé
  → Au envoi : dé-pseudonymisation à la volée
```

**Pourquoi RGPD** : le LLM ne traite jamais de PII en clair.
Le mapping pseudonyme→original n'existe qu'en mémoire pendant la requête.

### 4. Validation humaine obligatoire

```
Draft.status:
  PENDING_APPROVAL → [humain approuve] → APPROVED → [job send] → SENT
                   → [humain rejette]  → REJECTED
```

La route `POST /campaigns/:id/launch` retourne `409` si des drafts
sont encore `PENDING_APPROVAL`. Le job `SEND_MESSAGE` revérifie le statut
`APPROVED` avant toute action.

### 5. Jobs asynchrones avec idempotence

```
POST /leads → 202 { jobId }
     ↓
Job ENRICH_LEAD (idempotencyKey: enrich_<leadId>_<timestamp>)
     ↓
GET /jobs/:jobId → polling du statut
```

La table `Job` a une contrainte `UNIQUE` sur `idempotencyKey`.
Rejouer la même action avec les mêmes paramètres retourne le job existant.

### 6. Chiffrement AES-256-GCM

Champs PII (`firstNameEnc`, `emailEnc`, `phoneEnc`, `contentEnc`) :
- Algorithme : AES-256-GCM
- IV aléatoire 12 bytes à chaque chiffrement
- Clé depuis `ENCRYPTION_KEY` (64 chars hex)
- Format stocké : `iv:authTag:ciphertext` (hex)

### 7. RGPD — Anonymisation plutôt que suppression

`DELETE /leads/:id` ne supprime pas la ligne, elle :
- Vide les champs PII chiffrés
- Met `erasedAt` à now()
- Passe le statut à `DISQUALIFIED`
- Logge un `AuditEvent` de type `DATA_ERASED`

**Pourquoi** : préserver l'intégrité référrentielle (Interactions, Opportunities)
tout en respectant le droit à l'effacement.

### 8. Plafonds d'envoi

Vérifiés dans le job `SEND_MESSAGE` :
- Compte les interactions `EMAIL_SENT`/`SMS_SENT` du jour
- Compare à `MAX_EMAILS_PER_DAY` / `MAX_SMS_PER_DAY`
- Lève une erreur si le plafond est atteint

### 9. Transitions CRM validées

```
NEW → CONTACTED → QUALIFIED → APPOINTMENT_SET → WON
  │         │          │            │
  └─────────┴──────────┴────────────┴→ LOST
```

La map `VALID_TRANSITIONS` dans `routes/opportunities.ts` impose
les transitions autorisées. Toute autre retourne `409`.

### 10. Expurgation des logs

Pino配置 avec `redact` :
- `req.headers.authorization`, `req.headers.cookie`
- `*.emailEnc`, `*.phoneEnc`, `*.firstNameEnc`, `*.lastNameEnc`
- `*.contentEnc`, `*.bodyRendered`
- `*.password`, `*.secret`, `*.token`

Les champs sensibles sont retirés (`remove: true`) des logs.
