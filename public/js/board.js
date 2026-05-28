const params = new URLSearchParams(window.location.search);
const n = parseInt(params.get('players'), 10) || 0;

const container = document.getElementById('players-board');
const TOTAL_AVATARS = 13;

const startGameBtn = document.getElementById('startGameBtn');
startGameBtn.disabled = true;

function validateBoard() {
    const cards = container.querySelectorAll('.player-card'); // [web:161]
    if (!cards.length) {
        startGameBtn.disabled = true;
        return;
    }

    const used = new Set();
    let ok = true;

    for (const card of cards) {
        const name = card.querySelector('.player-name')?.value.trim() ?? "";
        const idx = Number(card.dataset.avatarIndex || 0);

        if (!name) { ok = false; break; }
        if (idx === 0) { ok = false; break; }
        if (used.has(idx)) { ok = false; break; }
        used.add(idx);
    }

    startGameBtn.disabled = !ok;
}

for (let i = 0; i < n; i++) {
    const card = document.createElement('div');
    card.className = 'player-card';
    card.dataset.avatarIndex = "0";

    const avatarContainer = document.createElement('div');
    avatarContainer.className = 'avatar-container';

    const prevBtn = document.createElement('button');
    prevBtn.className = 'avatar-nav avatar-nav--prev';
    prevBtn.type = 'button';
    prevBtn.textContent = '‹';

    const nextBtn = document.createElement('button');
    nextBtn.className = 'avatar-nav avatar-nav--next';
    nextBtn.type = 'button';
    nextBtn.textContent = '›';

    const avatarImg = document.createElement('img');
    avatarImg.className = 'avatar';
    avatarImg.src = '/img/avatar-default.jpg';
    avatarImg.alt = `Avatar giocatore ${i + 1}`;

    const changeAvatar = (delta) => {
        let idx = Number(card.dataset.avatarIndex || 0);
        idx += delta;

        if (idx < 1) idx = TOTAL_AVATARS;
        if (idx > TOTAL_AVATARS) idx = 1;

        card.dataset.avatarIndex = String(idx);
        avatarImg.src = `/img/avatar${idx}.jpg`;

        validateBoard();
    };

    prevBtn.addEventListener('click', () => changeAvatar(-1));
    nextBtn.addEventListener('click', () => changeAvatar(1));

    avatarContainer.appendChild(prevBtn);
    avatarContainer.appendChild(avatarImg);
    avatarContainer.appendChild(nextBtn);

    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = `Giocatore ${i + 1}`;
    input.className = 'player-name';
    input.addEventListener('input', validateBoard);

    card.appendChild(avatarContainer);
    card.appendChild(input);
    container.appendChild(card);
}

validateBoard();

startGameBtn.addEventListener('click', async () => {
    if (startGameBtn.disabled) return;

    const cards = container.querySelectorAll('.player-card');
    const players = Array.from(cards).map(card => ({
        name: card.querySelector('.player-name').value.trim(),
        avatarIndex: Number(card.dataset.avatarIndex || 0),
    }));

    const res = await fetch('/api/game/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ players }),
    });

    if (res.redirected) window.location.href = res.url;
});
