(async () => {
    const root = document.getElementById('gameRoot');
    if (!root) return;

    const parts = window.location.pathname.split('/').filter(Boolean);
    const gameId = parts[parts.length - 1];

    // ---- refs dialog ----
    const dlg       = document.getElementById('questionDlg');
    const qTitle    = document.getElementById('qTitle');
    const qText     = document.getElementById('qText');
    const qMedia    = document.getElementById('qMedia');
    const qOptions  = document.getElementById('qOptions');
    const qClose    = document.getElementById('qClose');
    const qCloseX   = document.getElementById('qCloseX');

    // nuovi elementi risposta (aggiunti dinamicamente se non esistono già nel DOM)
    let qAnswerInput  = document.getElementById('qAnswerInput');
    let qSubmitBtn    = document.getElementById('qSubmitBtn');
    let qFeedback     = document.getElementById('qFeedback');

    if (!qAnswerInput) {
        qAnswerInput = document.createElement('input');
        qAnswerInput.id = 'qAnswerInput';
        qAnswerInput.type = 'text';
        qAnswerInput.className = 'q-answer-input';
        qAnswerInput.placeholder = 'Scrivi la tua risposta...';
        qAnswerInput.autocomplete = 'off';
        qAnswerInput.hidden = true;
        dlg.insertBefore(qAnswerInput, qClose.parentElement ?? qClose);
    }

    if (!qSubmitBtn) {
        qSubmitBtn = document.createElement('button');
        qSubmitBtn.id = 'qSubmitBtn';
        qSubmitBtn.type = 'button';
        qSubmitBtn.className = 'btn-submit';
        qSubmitBtn.textContent = 'Invia risposta';
        qSubmitBtn.hidden = true;
        dlg.insertBefore(qSubmitBtn, qClose.parentElement ?? qClose);
    }

    if (!qFeedback) {
        qFeedback = document.createElement('div');
        qFeedback.id = 'qFeedback';
        qFeedback.className = 'q-feedback';
        qFeedback.hidden = true;
        dlg.insertBefore(qFeedback, qClose.parentElement ?? qClose);
    }

    // ---- stato ----
    let current = null; // { btn, q, points, cat }
    let currentPlayerIndex = 0;
    let players = [];
    let scoreEls = [];
    let gameOver = false;
    let homeBtn = null;

    // flag: risposta già inviata per la domanda corrente
    let answered = false;

    // ---- helpers ----
    async function refreshGameStatus() {
        const r = await fetch(`/api/game/${gameId}/status`);
        const d = await r.json();
        if (!d.ok) return;
        const atRoundStart = (currentPlayerIndex === 0);
        gameOver = atRoundStart && !!d.gameOver;
        setActivePlayer(currentPlayerIndex);
        if (homeBtn) homeBtn.hidden = !gameOver;
    }

    function setActivePlayer(idx) {
        document.querySelectorAll('.player-pill').forEach(el => el.classList.remove('is-active'));
        if (gameOver) return;
        const el = document.querySelector(`.player-pill[data-player-index="${idx}"]`);
        if (el) el.classList.add('is-active');
    }

    function clearMedia() {
        qMedia.querySelectorAll('audio').forEach(a => a.pause());
        qMedia.innerHTML = '';
    }

    function renderMedia(mediaList) {
        clearMedia();
        if (!Array.isArray(mediaList) || mediaList.length === 0) return;
        for (const m of mediaList) {
            const type = String(m.type || '').toLowerCase();
            if (type === 'image') {
                const img = document.createElement('img');
                img.className = 'q-media-img';
                img.src = m.url;
                img.alt = 'Immagine domanda';
                qMedia.appendChild(img);
            } else if (type === 'audio') {
                const audio = document.createElement('audio');
                audio.className = 'q-media-audio';
                audio.controls = true;
                audio.preload = 'metadata';
                audio.src = m.url;
                qMedia.appendChild(audio);
            }
        }
    }

    window.addEventListener('pagehide', () => {
        navigator.sendBeacon(`/api/game/${gameId}/end`);
    });

    // reset UI domanda al cambio cella
    function resetQuestion() {
        qOptions.innerHTML = '';
        qOptions.hidden = true;
        qAnswerInput.value = '';
        qAnswerInput.hidden = true;
        qAnswerInput.disabled = false;
        qSubmitBtn.hidden = true;
        qSubmitBtn.disabled = false;
        qSubmitBtn.textContent = 'Invia risposta';
        qFeedback.hidden = true;
        qFeedback.textContent = '';
        qFeedback.className = 'q-feedback';
        answered = false;
    }

    // mostra feedback dopo risposta del server
    function showFeedback(correct, deltaPoints) {
        qFeedback.hidden = false;
        if (correct) {
            qFeedback.className = 'q-feedback q-feedback--correct';
            qFeedback.textContent = `✓ Corretto! +${deltaPoints} punti`;
        } else {
            qFeedback.className = 'q-feedback q-feedback--wrong';
            qFeedback.textContent = `✗ Sbagliato! ${deltaPoints} punti`;
        }
    }

    // render opzioni MCQ come bottoni selezionabili
    function renderOptions(q) {
        qOptions.innerHTML = '';
        qOptions.hidden = true;
        if (q.question_type !== 'MCQ') return;
        if (!Array.isArray(q.options) || q.options.length === 0) return;
        qOptions.hidden = false;
        q.options.forEach((optText, idx) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'q-opt';
            b.textContent = optText;
            b.dataset.optionOrder = String(idx + 1);
            // click su opzione: deseleziona le altre, seleziona questa
            b.addEventListener('click', () => {
                if (answered) return;
                qOptions.querySelectorAll('.q-opt').forEach(btn => btn.classList.remove('q-opt--selected'));
                b.classList.add('q-opt--selected');
                qSubmitBtn.disabled = false;
            });
            qOptions.appendChild(b);
        });
    }

    // render input testo per OPEN
    function renderOpenInput() {
        qAnswerInput.hidden = false;
        qAnswerInput.value = '';
        qAnswerInput.disabled = false;
        // abilita submit solo se c'è testo
        qSubmitBtn.disabled = true;
        qAnswerInput.addEventListener('input', onAnswerInput);
    }

    function onAnswerInput() {
        qSubmitBtn.disabled = !qAnswerInput.value.trim();
    }

    // invio risposta al server
    async function submitAnswer() {
        if (!current || answered) return;
        const q = current.q;
        const p = players[currentPlayerIndex];

        let body = {
            sessionPlayerId: Number(p.sessionPlayerId),
            questionId: Number(q.question_id),
        };

        if (q.question_type === 'MCQ') {
            const selected = qOptions.querySelector('.q-opt--selected');
            if (!selected) return;
            body.selectedOptionOrder = Number(selected.dataset.optionOrder);
        } else {
            const text = qAnswerInput.value.trim();
            if (!text) return;
            body.answerText = text;
        }

        // blocca ulteriori invii
        answered = true;
        qSubmitBtn.disabled = true;
        qSubmitBtn.textContent = 'Invio...';
        qAnswerInput.disabled = true;
        qOptions.querySelectorAll('.q-opt').forEach(b => b.disabled = true);

        try {
            const res = await fetch(`/api/game/${gameId}/answer`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const data = await res.json();

            if (!data.ok) {
                qFeedback.hidden = false;
                qFeedback.className = 'q-feedback q-feedback--error';
                qFeedback.textContent = `Errore: ${data.error || 'risposta non registrata'}`;
                qSubmitBtn.disabled = false;
                qSubmitBtn.textContent = 'Riprova';
                answered = false;
                return;
            }

            // mostra esito + highlight MCQ
            showFeedback(data.correct, data.deltaPoints);

            if (q.question_type === 'MCQ') {
                // evidenzia opzione giusta/sbagliata dopo risposta
                qOptions.querySelectorAll('.q-opt').forEach(btn => {
                    if (btn.classList.contains('q-opt--selected')) {
                        btn.classList.add(data.correct ? 'q-opt--correct' : 'q-opt--wrong');
                    }
                });
            }

            // aggiorna punteggio in UI
            scoreEls[currentPlayerIndex].textContent = String(data.score);

            // disabilita cella
            current.btn.disabled = true;

            // avanza player
            currentPlayerIndex = (currentPlayerIndex + 1) % players.length;
            setActivePlayer(currentPlayerIndex);

            // aggiorna stato partita
            await refreshGameStatus();

            // abilita chiusura
            qClose.disabled = false;

        } catch (err) {
            console.error('[submitAnswer]', err);
            qFeedback.hidden = false;
            qFeedback.className = 'q-feedback q-feedback--error';
            qFeedback.textContent = 'Errore di rete. Riprova.';
            qSubmitBtn.disabled = false;
            qSubmitBtn.textContent = 'Riprova';
            answered = false;
        }
    }

    // ---- listeners dialog ----
    qCloseX.addEventListener('click', () => {
        if (!answered && !gameOver) return; // non chiudere senza rispondere
        dlg.close('');
    });

    qClose.addEventListener('click', () => {
        dlg.close('');
    });

    qSubmitBtn.addEventListener('click', submitAnswer);

    // invio con Enter nel campo testo OPEN
    qAnswerInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !qSubmitBtn.disabled) submitAnswer();
    });

    dlg.addEventListener('close', () => {
        current = null;
        clearMedia();
        resetQuestion();
        qClose.disabled = false;
    });

    // ---- carica dati partita ----
    const res = await fetch(`/api/game/${gameId}`);
    const data = await res.json();
    if (!data.ok) { root.textContent = 'Partita non trovata'; return; }
    players = data.game.players;

    await refreshGameStatus();

    // ---- carica board ----
    const boardRes = await fetch(`/api/game/${gameId}/board`);
    const boardData = await boardRes.json();
    if (!boardData.ok) { root.textContent = 'Board non trovata'; return; }

    const values = [100, 200, 300, 400, 500];
    const questionByCell = new Map();
    boardData.board.forEach(row => {
        questionByCell.set(`${row.category_id}:${row.base_points}`, row);
    });

    const catMap = new Map();
    boardData.board.forEach(row => catMap.set(row.category_id, row.category_name));
    const categories = [...catMap.entries()].map(([category_id, name]) => ({ category_id, name }));

    root.style.gridTemplateColumns = `var(--side-col) repeat(${categories.length}, 1fr)`;

    // ---- colonna players ----
    const playersCol = document.createElement('div');
    playersCol.className = 'players-col';

    players.forEach((p, idx) => {
        const row = document.createElement('div');
        row.className = 'player-pill';
        row.dataset.playerIndex = String(idx);

        const img = document.createElement('img');
        img.className = 'player-pill__avatar';
        img.src = `/img/avatar${p.avatarIndex}.jpg`;
        img.alt = p.name;

        const meta = document.createElement('div');
        meta.className = 'player-pill__meta';

        const name = document.createElement('div');
        name.className = 'player-pill__name';
        name.textContent = p.name;

        const score = document.createElement('div');
        score.className = 'player-pill__score';
        score.textContent = '0';
        scoreEls[idx] = score;

        meta.appendChild(name);
        meta.appendChild(score);
        row.appendChild(img);
        row.appendChild(meta);
        playersCol.appendChild(row);
    });

    homeBtn = document.createElement('button');
    homeBtn.type = 'button';
    homeBtn.className = 'home-btn';
    homeBtn.textContent = 'Torna alla home';
    homeBtn.hidden = true;
    homeBtn.addEventListener('click', async () => {
        try { await fetch(`/api/game/${gameId}/end`, { method: 'POST' }); } catch {}
        window.location.assign('/');
    });
    playersCol.appendChild(homeBtn);
    root.appendChild(playersCol);

    // ---- carica punteggi salvati ----
    const scoreRes = await fetch(`/api/game/${gameId}/scores`);
    const scoreData = await scoreRes.json();
    if (scoreData.ok) {
        const map = new Map(scoreData.scores.map(r => [Number(r.session_player_id), Number(r.score)]));
        players.forEach((p, i) => {
            scoreEls[i].textContent = String(map.get(Number(p.sessionPlayerId)) ?? 0);
        });
    }

    setActivePlayer(currentPlayerIndex);
    if (homeBtn) homeBtn.hidden = !gameOver;

    // ---- categorie + celle ----
    categories.forEach((cat) => {
        const col = document.createElement('div');
        col.className = 'cat-col';

        const header = document.createElement('div');
        header.className = 'cat-header';
        header.textContent = cat.name;
        col.appendChild(header);

        values.forEach((v) => {
            const btn = document.createElement('button');
            btn.className = 'cell-btn';
            btn.type = 'button';
            btn.textContent = v;

            btn.addEventListener('click', () => {
                if (gameOver) return;
                const q = questionByCell.get(`${cat.category_id}:${v}`);
                if (!q) return;

                current = { btn, q, points: v, cat };

                qTitle.textContent = `${cat.name} - ${v}`;
                qText.textContent = q.text;

                resetQuestion();
                renderMedia(q.media || []);
                dlg.classList.toggle('q-dlg--no-media', !q.media || q.media.length === 0);

                if (q.question_type === 'MCQ') {
                    renderOptions(q);
                    qSubmitBtn.hidden = false;
                    qSubmitBtn.disabled = true; // si abilita solo dopo selezione
                } else {
                    renderOpenInput();
                    qSubmitBtn.hidden = false;
                }

                // impedisci chiusura finché non si risponde
                qClose.disabled = true;

                if (!dlg.open) dlg.showModal();
            });

            col.appendChild(btn);
        });

        root.appendChild(col);
    });

})();