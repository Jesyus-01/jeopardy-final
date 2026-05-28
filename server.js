// server.js
import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { pool } from './db.js';
import crypto from 'node:crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const publicDir = path.join(__dirname, "public");

const games = new Map(); // gameId -> { sessionId, players, createdAt }

// --- pulizia partite abbandonate (TTL 24h) ---
setInterval(() => {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [id, g] of games) {
        if (g.createdAt < cutoff) games.delete(id);
    }
}, 60 * 60 * 1000);

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(publicDir));

app.get("/", (req, res) => {
    res.sendFile(path.join(publicDir, "index.html"));
});

// --- diagnostica: solo in sviluppo ---
if (process.env.NODE_ENV !== 'production') {
    app.get("/db-check", async (req, res) => {
        try {
            const r = await pool.query("SELECT count(*)::int AS n FROM public.questions");
            res.json({ ok: true, questions: r.rows[0].n });
        } catch (err) {
            console.error('[db-check]', err);
            res.status(500).json({ ok: false, error: 'db error' });
        }
    });
}

app.post("/start", (req, res) => {
    const n = Number(req.body.players);
    if (!Number.isInteger(n) || n < 2 || n > 4) return res.status(400).send("players non valido");
    res.redirect(303, `/board?players=${n}`);
});

app.get("/board", (req, res) => {
    res.sendFile(path.join(publicDir, "board.html"));
});

// ----------------------------------------------------------------
// POST /api/game/start
// ----------------------------------------------------------------
app.post('/api/game/start', async (req, res) => {
    const players = req.body?.players;

    if (!Array.isArray(players) || players.length < 2) {
        return res.status(400).send('Players non valido');
    }

    for (const p of players) {
        if (!p?.name || !String(p.name).trim()) {
            return res.status(400).send('Nome mancante');
        }
        const name = String(p.name).trim();
        if (name.length > 32) {
            return res.status(400).send('Nome troppo lungo (max 32 caratteri)');
        }
        if (!Number.isInteger(p.avatarIndex) || p.avatarIndex <= 0) {
            return res.status(400).send('Avatar non valido');
        }
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const insSession = await client.query(
            `INSERT INTO public.game_sessions (title) VALUES ($1) RETURNING session_id`,
            ['Jeopardy session']
        );
        const sessionId = insSession.rows[0].session_id;

        const savedPlayers = [];

        for (const p of players) {
            const username = String(p.name).trim();
            const avatarIndex = Number(p.avatarIndex);

            const av = await client.query(
                `SELECT avatar_id FROM public.avatars ORDER BY avatar_id ASC OFFSET $1 LIMIT 1`,
                [avatarIndex - 1]
            );
            if (av.rowCount !== 1) throw new Error(`Avatar index out of range: ${avatarIndex}`);
            const avatarId = av.rows[0].avatar_id;

            const up = await client.query(
                `INSERT INTO public.players (username, avatar_id)
                 VALUES ($1, $2)
                 ON CONFLICT (username) DO UPDATE SET avatar_id = EXCLUDED.avatar_id
                 RETURNING player_id`,
                [username, avatarId]
            );
            const playerId = up.rows[0].player_id;

            const spIns = await client.query(
                `INSERT INTO public.session_players (session_id, player_id)
                 VALUES ($1, $2)
                 ON CONFLICT (session_id, player_id) DO NOTHING
                 RETURNING session_player_id`,
                [sessionId, playerId]
            );

            let sessionPlayerId;
            if (spIns.rowCount === 1) {
                sessionPlayerId = spIns.rows[0].session_player_id;
            } else {
                const spSel = await client.query(
                    `SELECT session_player_id FROM public.session_players
                     WHERE session_id = $1 AND player_id = $2`,
                    [sessionId, playerId]
                );
                sessionPlayerId = spSel.rows[0].session_player_id;
            }

            savedPlayers.push({ name: username, avatarIndex, playerId, sessionPlayerId });
        }

        // genera board (25 domande)
        const catR = await client.query(
            `SELECT category_id FROM public.categories ORDER BY name ASC LIMIT 5`
        );
        if (catR.rowCount !== 5) throw new Error('Categorie insufficienti per la board');

        const categoryIds = catR.rows.map(r => r.category_id);
        const points = [100, 200, 300, 400, 500];

        // prova domande mai usate in nessuna sessione
        let pick = await client.query(
            `WITH candidates AS (
               SELECT q.question_id, q.category_id, q.base_points,
                      ROW_NUMBER() OVER (PARTITION BY q.category_id, q.base_points ORDER BY RANDOM()) AS rn
               FROM public.questions q
               WHERE q.category_id = ANY($1::bigint[])
                 AND q.base_points = ANY($2::int[])
                 AND NOT EXISTS (
                   SELECT 1 FROM public.session_questions sq WHERE sq.question_id = q.question_id
                 )
             )
             SELECT question_id FROM candidates WHERE rn = 1`,
            [categoryIds, points]
        );

        // fallback: pesca tra tutte
        if (pick.rowCount !== 25) {
            pick = await client.query(
                `WITH candidates AS (
                   SELECT q.question_id, q.category_id, q.base_points,
                          ROW_NUMBER() OVER (PARTITION BY q.category_id, q.base_points ORDER BY RANDOM()) AS rn
                   FROM public.questions q
                   WHERE q.category_id = ANY($1::bigint[])
                     AND q.base_points = ANY($2::int[])
                 )
                 SELECT question_id FROM candidates WHERE rn = 1`,
                [categoryIds, points]
            );
        }

        if (pick.rowCount !== 25) throw new Error(`Board incompleta: ${pick.rowCount}/25`);

        let order = 1;
        for (const row of pick.rows) {
            await client.query(
                `INSERT INTO public.session_questions (session_id, question_id, asked_order)
                 VALUES ($1, $2, $3)`,
                [sessionId, row.question_id, order++]
            );
        }

        await client.query('COMMIT');

        const gameId = crypto.randomUUID();
        games.set(gameId, {
            sessionId,
            players: savedPlayers,
            createdAt: Date.now(),
        });

        return res.redirect(303, `/game/${gameId}`);
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('[game/start]', err);
        return res.status(500).send('Errore interno del server');
    } finally {
        client.release();
    }
});

// ----------------------------------------------------------------
// POST /api/game/:gameId/answer
// Riceve la risposta dell'utente, valida lato server, calcola punti.
// Body MCQ:  { sessionPlayerId, questionId, selectedOptionOrder }
// Body OPEN: { sessionPlayerId, questionId, answerText }
// ----------------------------------------------------------------
app.post('/api/game/:gameId/answer', async (req, res) => {
    const game = games.get(req.params.gameId);
    if (!game) return res.status(404).json({ ok: false, error: 'game not found' });

    const { sessionPlayerId, questionId, selectedOptionOrder, answerText } = req.body || {};

    if (!Number.isInteger(sessionPlayerId)) {
        return res.status(400).json({ ok: false, error: 'sessionPlayerId required' });
    }
    if (!Number.isInteger(questionId)) {
        return res.status(400).json({ ok: false, error: 'questionId required' });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // verifica che il player appartenga davvero a questa sessione
        const playerCheck = await client.query(
            `SELECT 1 FROM public.session_players
             WHERE session_player_id = $1 AND session_id = $2`,
            [sessionPlayerId, game.sessionId]
        );
        if (playerCheck.rowCount !== 1) {
            await client.query('ROLLBACK');
            return res.status(403).json({ ok: false, error: 'player not in this game' });
        }

        // recupera dati domanda + risposta corretta dal DB
        const q = await client.query(
            `SELECT
               sq.session_question_id,
               q.question_type,
               q.base_points,
               q.correct_open_answer,
               MAX(co.option_order) FILTER (WHERE co.is_correct = true) AS correct_option_order
             FROM public.session_questions sq
             JOIN public.questions q ON q.question_id = sq.question_id
             LEFT JOIN public.choice_options co ON co.question_id = q.question_id
             WHERE sq.session_id = $1 AND sq.question_id = $2
             GROUP BY sq.session_question_id, q.question_type, q.base_points, q.correct_open_answer`,
            [game.sessionId, questionId]
        );
        if (q.rowCount !== 1) {
            await client.query('ROLLBACK');
            return res.status(404).json({ ok: false, error: 'question not found in this game' });
        }

        const row = q.rows[0];
        let isCorrect = false;

        if (row.question_type === 'MCQ') {
            if (!Number.isInteger(selectedOptionOrder)) {
                await client.query('ROLLBACK');
                return res.status(400).json({ ok: false, error: 'selectedOptionOrder required for MCQ' });
            }
            isCorrect = Number(row.correct_option_order) === selectedOptionOrder;

        } else if (row.question_type === 'OPEN') {
            if (typeof answerText !== 'string' || !answerText.trim()) {
                await client.query('ROLLBACK');
                return res.status(400).json({ ok: false, error: 'answerText required for OPEN' });
            }
            // normalizzazione: trim, lowercase, spazi multipli, accenti
            const normalize = (s) =>
                s.trim().toLowerCase()
                    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                    .replace(/\s+/g, ' ');
            isCorrect = normalize(answerText) === normalize(row.correct_open_answer || '');

        } else {
            await client.query('ROLLBACK');
            return res.status(400).json({ ok: false, error: 'unknown question type' });
        }

        // il server decide i punti, il client non manda deltaPoints
        const deltaPoints = isCorrect ? Number(row.base_points) : -Number(row.base_points);

        await client.query(
            `INSERT INTO public.player_question_events (session_player_id, session_question_id, delta_points)
             VALUES ($1, $2, $3)
             ON CONFLICT (session_player_id, session_question_id) DO NOTHING`,
            [sessionPlayerId, row.session_question_id, deltaPoints]
        );

        const sc = await client.query(
            `SELECT COALESCE(SUM(delta_points), 0) AS score
             FROM public.player_question_events
             WHERE session_player_id = $1`,
            [sessionPlayerId]
        );

        await client.query('COMMIT');
        return res.json({
            ok: true,
            correct: isCorrect,
            deltaPoints,
            score: Number(sc.rows[0].score),
        });
    } catch (err) {
        await client.query('ROLLBACK');
        console.error('[answer]', err);
        return res.status(500).json({ ok: false, error: 'Errore interno del server' });
    } finally {
        client.release();
    }
});

// ----------------------------------------------------------------
// GET /api/game/:gameId/status
// ----------------------------------------------------------------
app.get('/api/game/:gameId/status', async (req, res) => {
    const game = games.get(req.params.gameId);
    if (!game) return res.status(404).json({ ok: false });

    try {
        const playersCount = game.players.length;

        const r = await pool.query(
            `WITH judged AS (
               SELECT DISTINCT sq.session_question_id
               FROM public.session_questions sq
               JOIN public.player_question_events pqe ON pqe.session_question_id = sq.session_question_id
               WHERE sq.session_id = $1
             )
             SELECT
               (SELECT COUNT(*) FROM public.session_questions sq WHERE sq.session_id = $1) AS total_questions,
               (SELECT COUNT(*) FROM public.session_questions sq
                WHERE sq.session_id = $1
                  AND NOT EXISTS (SELECT 1 FROM judged j WHERE j.session_question_id = sq.session_question_id)
               ) AS remaining_questions`,
            [game.sessionId]
        );

        const totalQuestions = Number(r.rows[0].total_questions);
        const remainingQuestions = Number(r.rows[0].remaining_questions);
        const canCompleteRound = remainingQuestions >= playersCount;

        res.json({
            ok: true,
            playersCount,
            totalQuestions,
            remainingQuestions,
            canCompleteRound,
            gameOver: !canCompleteRound,
        });
    } catch (err) {
        console.error('[status]', err);
        res.status(500).json({ ok: false, error: 'Errore interno del server' });
    }
});

// ----------------------------------------------------------------
// POST /api/game/:gameId/end
// ----------------------------------------------------------------
app.post('/api/game/:gameId/end', async (req, res) => {
    const game = games.get(req.params.gameId);
    if (!game) return res.status(404).json({ ok: false });

    try {
        await pool.query(
            `UPDATE public.game_sessions SET ended_at = now() WHERE session_id = $1`,
            [game.sessionId]
        );
        res.json({ ok: true });
    } catch (err) {
        console.error('[end]', err);
        res.status(500).json({ ok: false, error: 'Errore interno del server' });
    }
});

// ----------------------------------------------------------------
// GET /api/game/:gameId/scores
// ----------------------------------------------------------------
app.get('/api/game/:gameId/scores', async (req, res) => {
    const game = games.get(req.params.gameId);
    if (!game) return res.status(404).json({ ok: false });

    try {
        const r = await pool.query(
            `SELECT sp.session_player_id,
                    COALESCE(SUM(pqe.delta_points), 0) AS score
             FROM public.session_players sp
             LEFT JOIN public.player_question_events pqe ON pqe.session_player_id = sp.session_player_id
             WHERE sp.session_id = $1
             GROUP BY sp.session_player_id`,
            [game.sessionId]
        );
        res.json({ ok: true, scores: r.rows });
    } catch (err) {
        console.error('[scores]', err);
        res.status(500).json({ ok: false, error: 'Errore interno del server' });
    }
});

// ----------------------------------------------------------------
// GET /api/game/:gameId/board
// SICURO: non restituisce correct_answer né correct_option_order
// ----------------------------------------------------------------
app.get('/api/game/:gameId/board', async (req, res) => {
    const game = games.get(req.params.gameId);
    if (!game) return res.status(404).json({ ok: false });

    try {
        const r = await pool.query(`
            SELECT
              c.category_id,
              c.name AS category_name,
              q.base_points,
              q.question_id,
              q.text,
              q.question_type,

              -- MEDIA: [{type, url}]
              COALESCE(
                json_agg(
                  json_build_object(
                    'type', lower(qm.media_type),
                    'url', '/media/' || c.media_subdir || '/' || qm.filename
                  )
                ) FILTER (WHERE qm.filename IS NOT NULL),
                '[]'::json
              ) AS media,

              -- OPZIONI (MCQ): ["...", "..."] ordinate per option_order
              COALESCE(
                json_agg(co.option_text ORDER BY co.option_order)
                  FILTER (WHERE co.option_id IS NOT NULL),
                '[]'::json
              ) AS options

              -- NOTA: correct_answer e correct_option_order sono stati rimossi.
              -- La validazione avviene lato server in POST /api/game/:gameId/answer

            FROM public.session_questions sq
            JOIN public.questions q ON q.question_id = sq.question_id
            JOIN public.categories c ON c.category_id = q.category_id
            LEFT JOIN public.question_media qm ON qm.question_id = q.question_id
            LEFT JOIN public.choice_options co ON co.question_id = q.question_id
            WHERE sq.session_id = $1
            GROUP BY
              c.category_id, c.name, c.media_subdir,
              q.base_points, q.question_id, q.text, q.question_type
            ORDER BY c.name ASC, q.base_points ASC
        `, [game.sessionId]);

        res.json({ ok: true, board: r.rows });
    } catch (err) {
        console.error('[board]', err);
        res.status(500).json({ ok: false, error: 'Errore interno del server' });
    }
});

// ----------------------------------------------------------------
// GET /game/:gameId  (serve game.html)
// ----------------------------------------------------------------
app.get('/game/:gameId', (req, res) => {
    res.sendFile(path.join(publicDir, 'game.html'));
});

// ----------------------------------------------------------------
// GET /api/game/:gameId  (stato partita in memoria)
// ----------------------------------------------------------------
app.get('/api/game/:gameId', (req, res) => {
    const game = games.get(req.params.gameId);
    if (!game) return res.status(404).json({ ok: false });
    res.json({ ok: true, game });
});

// ----------------------------------------------------------------
// GET /api/categories
// ----------------------------------------------------------------
app.get('/api/categories', async (req, res) => {
    try {
        const r = await pool.query(
            `SELECT category_id, name FROM public.categories ORDER BY name ASC`
        );
        res.json({ ok: true, categories: r.rows });
    } catch (err) {
        console.error('[categories]', err);
        res.status(500).json({ ok: false, error: 'Errore interno del server' });
    }
});

const port = process.env.PORT || 3000;
app.listen(port, "0.0.0.0");