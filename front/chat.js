// Widget chat — communique avec le endpoint /chat du backend ELA
// Le backend proxy vers TON service IA (clé API côté serveur, jamais exposée).

(() => {
  const CONFIG = {
    chatEndpoint: (window.ELA_API_URL || 'http://localhost:3000/api/v1') + '/chat',
  };

  const toggle = document.getElementById('chat-toggle');
  const panel = document.getElementById('chat-panel');
  const closeBtn = document.getElementById('chat-close');
  const messages = document.getElementById('chat-messages');
  const form = document.getElementById('chat-form');
  const input = document.getElementById('chat-input');

  toggle.addEventListener('click', () => panel.classList.toggle('hidden'));
  closeBtn.addEventListener('click', () => panel.classList.add('hidden'));

  // Message de bienvenue
  addMessage(
    "Bonjour ! Je suis l'assistant ELA. Comment peux-je t'aider avec tes leads et campaigns ?",
    'assistant',
  );

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;

    input.value = '';
    addMessage(text, 'user');
    showTyping();

    try {
      const res = await fetch(CONFIG.chatEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text }),
      });

      removeTyping();

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        addMessage(err.error || `Erreur ${res.status}`, 'assistant');
        return;
      }

      const data = await res.json();
      addMessage(data.response || '(réponse vide)', 'assistant');
    } catch (err) {
      removeTyping();
      addMessage(
        "Impossible de contacter l'assistant. Vérifie que l'API backend est accessible.",
        'assistant',
      );
    }
  });

  function addMessage(text, role) {
    const div = document.createElement('div');
    div.className = `chat-message ${role}`;
    div.textContent = text;
    messages.appendChild(div);
    messages.scrollTop = messages.scrollHeight;
  }

  let typingIndicator = null;

  function showTyping() {
    typingIndicator = document.createElement('div');
    typingIndicator.className = 'chat-message assistant';
    typingIndicator.textContent = '…';
    messages.appendChild(typingIndicator);
    messages.scrollTop = messages.scrollHeight;
  }

  function removeTyping() {
    if (typingIndicator) {
      typingIndicator.remove();
      typingIndicator = null;
    }
  }
})();
