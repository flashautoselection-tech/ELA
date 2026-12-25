// Configuration — à adapter selon ton déploiement
const CONFIG = {
  // URL de ton API backend (Fastify). En prod : https://api.tondomaine.com
  // En dev local : http://localhost:3000
  apiBaseUrl: window.ELA_API_URL || 'http://localhost:3000/api/v1',
};

// ---------------------------------------------------------------------------
// Navigation entre les vues
// ---------------------------------------------------------------------------
document.querySelectorAll('nav button').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('nav button').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(`view-${btn.dataset.view}`).classList.add('active');
    loadView(btn.dataset.view);
  });
});

// ---------------------------------------------------------------------------
// API helper
// ---------------------------------------------------------------------------
async function api(path, options = {}) {
  const res = await fetch(`${CONFIG.apiBaseUrl}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `HTTP ${res.status}`);
  }
  return res.json();
}

// ---------------------------------------------------------------------------
// Vue Leads
// ---------------------------------------------------------------------------
async function loadLeads() {
  const container = document.getElementById('leads-list');
  container.innerHTML = '<p>Chargement…</p>';
  try {
    const data = await api('/leads');
    if (data.data.length === 0) {
      container.innerHTML = '<p>Aucun lead. Importe ton premier lead !</p>';
      return;
    }
    container.innerHTML = data.data
      .map(
        (lead) => `
        <div class="card">
          <h3>${escapeHtml(lead.company || lead.pseudonym)}</h3>
          <div class="meta">
            ${lead.vehicleModel ? `🚗 ${escapeHtml(lead.vehicleModel)}` : ''}
            ${lead.province ? ` · ${escapeHtml(lead.province)}` : ''}
          </div>
          <span class="badge ${lead.status}">${lead.status}</span>
        </div>
      `,
      )
      .join('');
  } catch (err) {
    container.innerHTML = `<p style="color:var(--danger)">Erreur : ${err.message}. Vérifie que l'API est accessible.</p>`;
  }
}

// ---------------------------------------------------------------------------
// Vue Drafts (validation humaine)
// ---------------------------------------------------------------------------
async function loadDrafts() {
  const container = document.getElementById('drafts-list');
  container.innerHTML = '<p>Chargement…</p>';
  try {
    const drafts = await api('/drafts/pending');
    if (drafts.length === 0) {
      container.innerHTML = '<p>Aucun brouillon en attente. ✅</p>';
      return;
    }
    container.innerHTML = drafts
      .map(
        (draft) => `
        <div class="card">
          <h3>${draft.channel === 'email' ? '📧 Email' : '💬 SMS'}</h3>
          <div class="meta">Campagne : ${escapeHtml(draft.campaign.name)}</div>
          <div class="meta">Lead : ${escapeHtml(draft.lead.company || draft.lead.pseudonym)}</div>
          ${draft.subject ? `<p><strong>Objet :</strong> ${escapeHtml(draft.subject)}</p>` : ''}
          <p style="margin-top:0.5rem;white-space:pre-wrap">${escapeHtml(draft.body)}</p>
          <div class="actions">
            <button class="btn-approve" data-id="${draft.id}" data-action="approve">Approuver</button>
            <button class="btn-reject" data-id="${draft.id}" data-action="reject">Rejeter</button>
          </div>
        </div>
      `,
      )
      .join('');

    container.querySelectorAll('button[data-action]').forEach((btn) => {
      btn.addEventListener('click', () => handleDraftAction(btn.dataset.id, btn.dataset.action));
    });
  } catch (err) {
    container.innerHTML = `<p style="color:var(--danger)">Erreur : ${err.message}</p>`;
  }
}

async function handleDraftAction(draftId, action) {
  try {
    if (action === 'approve') {
      await api(`/drafts/${draftId}/approve`, {
        method: 'POST',
        body: JSON.stringify({ approvedBy: 'dashboard-user' }),
      });
    } else {
      const reason = prompt('Raison du rejet :');
      if (!reason) return;
      await api(`/drafts/${draftId}/reject`, {
        method: 'POST',
        body: JSON.stringify({ rejectedBy: 'dashboard-user', reason }),
      });
    }
    loadDrafts();
  } catch (err) {
    alert(`Erreur : ${err.message}`);
  }
}

// ---------------------------------------------------------------------------
// Vue Kanban
// ---------------------------------------------------------------------------
const STAGES = ['NEW', 'CONTACTED', 'QUALIFIED', 'APPOINTMENT_SET', 'WON', 'LOST'];
const STAGE_LABELS = {
  NEW: 'Nouveau',
  CONTACTED: 'Contacté',
  QUALIFIED: 'Qualifié',
  APPOINTMENT_SET: 'RDV fixé',
  WON: 'Gagné',
  LOST: 'Perdu',
};

async function loadKanban() {
  const board = document.getElementById('kanban-board');
  board.innerHTML = '<p>Chargement…</p>';
  try {
    const kanban = await api('/opportunities');
    board.innerHTML = STAGES.map(
      (stage) => `
      <div class="kanban-column" data-stage="${stage}">
        <h4>${STAGE_LABELS[stage]}</h4>
        ${(kanban[stage] || [])
          .map(
            (opp) => `
            <div class="kanban-card">
              ${escapeHtml(opp.lead.company || opp.lead.pseudonym)}
              ${opp.lead.vehicleModel ? `<br><small>🚗 ${escapeHtml(opp.lead.vehicleModel)}</small>` : ''}
            </div>
          `,
          )
          .join('')}
      </div>
    `,
    ).join('');
  } catch (err) {
    board.innerHTML = `<p style="color:var(--danger)">Erreur : ${err.message}</p>`;
  }
}

// ---------------------------------------------------------------------------
// Modal import lead
// ---------------------------------------------------------------------------
const modal = document.getElementById('import-modal');
document.getElementById('import-lead-btn').addEventListener('click', () => modal.showModal());
document.getElementById('cancel-import').addEventListener('click', () => modal.close());

document.getElementById('import-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const data = Object.fromEntries(new FormData(form));
  data.consentEmail = form.consentEmail.checked;

  try {
    await api('/leads', { method: 'POST', body: JSON.stringify(data) });
    modal.close();
    form.reset();
    loadLeads();
  } catch (err) {
    alert(`Erreur : ${err.message}`);
  }
});

// ---------------------------------------------------------------------------
// Utilitaires
// ---------------------------------------------------------------------------
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function loadView(view) {
  if (view === 'leads') loadLeads();
  if (view === 'drafts') loadDrafts();
  if (view === 'kanban') loadKanban();
}

// Chargement initial
loadLeads();
