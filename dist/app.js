(function () {
  "use strict";

  const STORAGE_KEY = "family-scorecard-v1";
  const RECORD_RESET_KEY = "bo-daylene-record-reset-2026-09-17";
  const SHARED_RECORD_URL = "/.netlify/functions/family-record";
  const IS_LOCAL_PREVIEW = location.hostname === "127.0.0.1" || location.hostname === "localhost";
  const TYPES = {
    rummy: { label: "Rummy", shortRule: "First to 500" },
    phase10: { label: "Phase 10", shortRule: "Complete all 10 phases" },
  };

  const app = document.getElementById("app");
  const newGameDialog = document.getElementById("new-game-dialog");
  const savedGamesDialog = document.getElementById("saved-games-dialog");
  const confirmDialog = document.getElementById("confirm-dialog");
  const editScoreDialog = document.getElementById("edit-score-dialog");
  const removePlayerDialog = document.getElementById("remove-player-dialog");
  const playerInputs = document.getElementById("player-inputs");
  const firstDealer = document.getElementById("first-dealer");
  const phaseModeField = document.getElementById("phase-mode-field");
  const phaseModeSelect = document.getElementById("phase-mode");
  const setupError = document.getElementById("setup-error");
  const toast = document.getElementById("toast");

  let setupType = "rummy";
  let scoreBeingEdited;
  let toastTimer;
  let sharedRecordTimer;
  let sharedRecordWrites = Promise.resolve();
  let cloudStatus = IS_LOCAL_PREVIEW ? "preview" : "connecting";
  let recordWasCleared = false;
  let state = loadState();
  let localRecordSignature = JSON.stringify(state.record);

  function emptyState() {
    return {
      version: 1,
      games: [],
      activeTab: "rummy",
      activeGameIdByType: { rummy: null, phase10: null },
      record: { boWins: 0, dayleneWins: 0, boPoints: 0, daylenePoints: 0, results: [], updatedAt: 0 },
      maintenanceFlags: [],
    };
  }

  function loadState() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.games)) {
        return { ...emptyState(), maintenanceFlags: [RECORD_RESET_KEY] };
      }
      const loaded = {
        ...emptyState(),
        ...parsed,
        activeGameIdByType: { ...emptyState().activeGameIdByType, ...parsed.activeGameIdByType },
        record: { ...emptyState().record, ...parsed.record },
      };
      if (!loaded.maintenanceFlags?.includes(RECORD_RESET_KEY)) {
        loaded.record = { boWins: 0, dayleneWins: 0, boPoints: 0, daylenePoints: 0, results: [], updatedAt: 0 };
        loaded.maintenanceFlags = [...(loaded.maintenanceFlags || []), RECORD_RESET_KEY];
        localStorage.setItem(STORAGE_KEY, JSON.stringify(loaded));
        recordWasCleared = true;
      }
      return loaded;
    } catch (error) {
      return { ...emptyState(), maintenanceFlags: [RECORD_RESET_KEY] };
    }
  }

  function saveState(options = {}) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      const nextSignature = JSON.stringify(state.record);
      const recordChanged = nextSignature !== localRecordSignature;
      localRecordSignature = nextSignature;
      if (recordChanged && options.syncRecord !== false) queueSharedRecordSave();
    } catch (error) {
      showToast("This browser could not save the latest change.");
    }
  }

  function uid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function formatDate(timestamp) {
    return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" }).format(
      new Date(timestamp),
    );
  }

  function normalizeName(name) {
    return name.trim().toLocaleLowerCase();
  }

  function getActiveGame(type = state.activeTab) {
    const gameId = state.activeGameIdByType[type];
    return state.games.find((game) => game.id === gameId) || null;
  }

  function phaseModeFor(game) {
    return game?.phaseMode === "automatic" ? "automatic" : "classic";
  }

  function phaseModeLabel(game) {
    return phaseModeFor(game) === "automatic" ? "Everyone advances" : "Classic rules";
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add("toast--show");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("toast--show"), 2200);
  }

  function cloudStatusLabel() {
    if (cloudStatus === "synced") return "Shared across devices";
    if (cloudStatus === "syncing") return "Saving shared record…";
    if (cloudStatus === "offline") return "Offline · saved on this device";
    if (cloudStatus === "error") return "Shared record unavailable";
    if (cloudStatus === "preview") return "Cloud sharing activates on Netlify";
    return "Loading shared record…";
  }

  function setCloudStatus(status) {
    cloudStatus = status;
    const statusNode = document.querySelector("[data-cloud-status]");
    if (!statusNode) return;
    statusNode.className = `record-sync-status record-sync-status--${status}`;
    statusNode.querySelector("span:last-child").textContent = cloudStatusLabel();
  }

  function normalizeSharedRecord(record) {
    return {
      boWins: Number.isSafeInteger(record?.boWins) ? record.boWins : 0,
      dayleneWins: Number.isSafeInteger(record?.dayleneWins) ? record.dayleneWins : 0,
      boPoints: Number.isSafeInteger(record?.boPoints) ? record.boPoints : 0,
      daylenePoints: Number.isSafeInteger(record?.daylenePoints) ? record.daylenePoints : 0,
      results: Array.isArray(record?.results) ? record.results : [],
      updatedAt: Number.isSafeInteger(record?.updatedAt) ? record.updatedAt : 0,
    };
  }

  async function requestSharedRecord(method, record) {
    const response = await fetch(SHARED_RECORD_URL, {
      method,
      headers: method === "PUT" ? { "Content-Type": "application/json" } : undefined,
      body: method === "PUT" ? JSON.stringify({ record }) : undefined,
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Shared record request failed.");
    return body;
  }

  async function loadSharedRecord() {
    if (IS_LOCAL_PREVIEW) {
      setCloudStatus("preview");
      return;
    }
    setCloudStatus("connecting");
    try {
      const body = await requestSharedRecord("GET");
      const cloudRecord = normalizeSharedRecord(body.record);
      const localRecord = normalizeSharedRecord(state.record);
      if (!body.exists || localRecord.updatedAt > cloudRecord.updatedAt) {
        await saveSharedRecord(state.record);
        return;
      }
      state.record = cloudRecord;
      saveState({ syncRecord: false });
      renderKeepingRoundDraft();
      setCloudStatus("synced");
    } catch (error) {
      setCloudStatus(navigator.onLine ? "error" : "offline");
    }
  }

  function queueSharedRecordSave() {
    if (IS_LOCAL_PREVIEW) return;
    window.clearTimeout(sharedRecordTimer);
    setCloudStatus(navigator.onLine ? "syncing" : "offline");
    sharedRecordTimer = window.setTimeout(() => saveSharedRecord(state.record), 350);
  }

  function saveSharedRecord(record) {
    sharedRecordWrites = sharedRecordWrites.then(async () => {
      if (state.record !== record) return;
      if (!navigator.onLine) {
        setCloudStatus("offline");
        return;
      }
      setCloudStatus("syncing");
      try {
        const body = await requestSharedRecord("PUT", record);
        if (state.record !== record) return;
        state.record = normalizeSharedRecord(body.record);
        saveState({ syncRecord: false });
        setCloudStatus("synced");
      } catch (error) {
        if (state.record === record) setCloudStatus("error");
      }
    });
    return sharedRecordWrites;
  }

  function typeGameCount(type) {
    return state.games.filter((game) => game.type === type).length;
  }

  function render() {
    const game = getActiveGame();
    app.innerHTML = `
      <header class="topbar">
        <div class="brand" aria-label="Family Scorecard">
          <div class="brand__mark" aria-hidden="true">+1</div>
          <div>
            <p class="brand__name">Family Scorecard</p>
            <p class="brand__note">Rounds remembered. Dealer tracked.</p>
          </div>
        </div>
        <div class="topbar__actions">
          <button class="button button--secondary" type="button" data-action="saved-games">
            <span aria-hidden="true">▤</span>
            <span class="button__label--desktop">Saved games</span>
          </button>
          <button class="button button--primary" type="button" data-action="new-game">+ New game</button>
        </div>
      </header>
      <div class="game-tabs-wrap">
        <nav class="game-tabs" role="tablist" aria-label="Game type">
          ${Object.keys(TYPES)
            .map(
              (type) => `
                <button
                  class="game-tab"
                  type="button"
                  role="tab"
                  aria-selected="${state.activeTab === type}"
                  data-tab="${type}"
                >
                  ${TYPES[type].label}<span class="game-tab__count">${typeGameCount(type)}</span>
                </button>`,
            )
            .join("")}
        </nav>
      </div>
      <main class="main">
        ${game ? renderGame(game) : renderEmpty(state.activeTab)}
      </main>`;
  }

  function renderKeepingRoundDraft() {
    const draft = new Map([...app.querySelectorAll("#round-form input")].map((input) => [
      input.name,
      input.type === "checkbox" ? input.checked : input.value,
    ]));
    const sheet = app.querySelector(".scoresheet__scroll");
    const scrollLeft = sheet?.scrollLeft || 0;
    render();
    app.querySelectorAll("#round-form input").forEach((input) => {
      if (!draft.has(input.name)) return;
      if (input.type === "checkbox") input.checked = draft.get(input.name);
      else input.value = draft.get(input.name);
    });
    const refreshedSheet = app.querySelector(".scoresheet__scroll");
    if (refreshedSheet) refreshedSheet.scrollLeft = scrollLeft;
  }

  function renderEmpty(type) {
    const isRummy = type === "rummy";
    return `
      <div class="empty-with-record">
        ${isRummy ? renderRummyRecord() : ""}
        <section class="empty-state">
          <div class="empty-state__copy">
            <p class="eyebrow">${TYPES[type].label}</p>
            <h1>${isRummy ? "Deal. Score. Reach 500." : "Ten phases. One scorecard."}</h1>
            <p>${
              isRummy
                ? "Add or subtract every round. If the leaders tie at 500 or more, the scorecard keeps only those players in a winner-take-all finish."
                : "Choose Classic rules or let everyone advance after every hand. Scores, phases, round winners, and the dealer are all tracked for you."
            }</p>
            <button class="button button--primary" type="button" data-action="new-game">Start ${TYPES[type].label}</button>
          </div>
          <div class="empty-state__score" aria-hidden="true">
            <div class="score-art__number">${isRummy ? "500" : "10"}</div>
            <div class="score-art__label">${isRummy ? "points to win" : "phases to finish"}</div>
          </div>
        </section>
      </div>`;
  }

  function renderRummyRecord() {
    return `<section class="record-card panel" aria-label="Bo and Daylene shared Rummy record">
      <div class="record-card__label">
        <p class="eyebrow">Two-player Rummy record</p>
        <h2>Bo vs. Daylene</h2>
        <p class="record-sync-status record-sync-status--${cloudStatus}" data-cloud-status>
          <span aria-hidden="true"></span><span>${cloudStatusLabel()}</span>
        </p>
      </div>
      <div class="record-score">
        <strong>${state.record.boWins}</strong>
        <span>Bo wins<b>${state.record.boPoints} total pts</b></span>
      </div>
      <div class="record-score">
        <strong>${state.record.dayleneWins}</strong>
        <span>Daylene wins<b>${state.record.daylenePoints} total pts</b></span>
      </div>
    </section>`;
  }

  function renderGame(game) {
    const dealer = game.players.find((player) => player.id === game.dealerId);
    const lastWentOut = getLastWentOut(game);
    const isComplete = game.status === "complete";
    const playerCount = seatedPlayers(game).length;
    const winnerNames = game.winnerIds
      .map((id) => game.players.find((player) => player.id === id)?.name)
      .filter(Boolean);
    const roundLabel = game.rounds.length + 1;

    return `
      <div class="game-layout">
        <header class="game-heading">
          <div>
            <p class="eyebrow">${TYPES[game.type].label} scorecard</p>
            <h1>${escapeHtml(game.name)}</h1>
            <p class="game-heading__meta">Started ${formatDate(game.createdAt)} · ${playerCount} players${
              game.type === "phase10" ? ` · ${phaseModeLabel(game)}` : ""
            }</p>
          </div>
          <div class="game-actions">
            <a class="button button--quiet button--small" href="#scoresheet">Scoresheet</a>
            ${!isComplete && playerCount > 2
              ? '<button class="button button--quiet button--small" type="button" data-action="remove-player">Remove player</button>'
              : ""}
            ${
              game.rounds.length
                ? `<button class="button button--quiet button--small" type="button" data-action="undo-round">↶ Undo last round</button>`
                : ""
            }
            ${
              isComplete
                ? `<button class="button button--quiet button--small" type="button" data-action="rematch">Rematch</button>`
                : `<button class="button button--quiet button--small" type="button" data-action="restart">Restart</button>`
            }
          </div>
        </header>

        ${
          game.type === "rummy"
            ? renderRummyRecord()
            : ""
        }

        ${
          game.tieBreakPlayerIds.length && !isComplete
            ? `<div class="tiebreak-callout">
                <strong>Winner-take-all tiebreak</strong>
                <span>Only ${game.tieBreakPlayerIds
                  .map((id) => escapeHtml(game.players.find((player) => player.id === id)?.name || ""))
                  .join(" and ")} score this round. Highest total wins.</span>
              </div>`
            : ""
        }

        ${
          isComplete
            ? `<section class="winner-banner">
                <div class="winner-banner__icon" aria-hidden="true">★</div>
                <div>
                  <h2>${winnerNames.length === 1 ? `${escapeHtml(winnerNames[0])} wins!` : `${winnerNames.map(escapeHtml).join(" & ")} tie!`}</h2>
                  <p>${winnerMessage(game, winnerNames)}</p>
                </div>
                <button class="button button--primary" type="button" data-action="rematch">Play a rematch</button>
              </section>`
            : ""
        }

        <section class="panel scoreboard" aria-label="Current scores">
          <div class="scoreboard__topline">
            <div class="stat">
              <span class="stat__label">Round</span>
              <span class="stat__value">${isComplete ? game.rounds.length : roundLabel}</span>
            </div>
            <div class="stat">
              <span class="stat__label">Dealer</span>
              <span class="stat__value">${escapeHtml(dealer?.name || "—")}</span>
            </div>
            <div class="stat">
              <span class="stat__label">Last out</span>
              <span class="stat__value">${escapeHtml(lastWentOut?.name || "—")}</span>
            </div>
          </div>
          <div class="player-list">
            ${game.players.map((player, index) => renderPlayerRow(game, player, index)).join("")}
          </div>
        </section>

        ${isComplete ? renderHistorySummary(game) : renderRoundEntry(game)}
        ${renderScoresheet(game)}
      </div>`;
  }

  function winnerMessage(game, names) {
    if (game.type === "phase10") {
      if (names.length > 1) return "They completed Phase 10 with the same lowest score.";
      return `${escapeHtml(names[0])} completed Phase 10 with the lowest finishing score.`;
    }
    if (game.tieBreakResolved) return `${escapeHtml(names[0])} finished the tiebreak with the highest total.`;
    return `${escapeHtml(names[0])} had the highest total when the target was reached.`;
  }

  function renderPlayerRow(game, player, index) {
    const isDealer = player.id === game.dealerId;
    const isTiebreak = game.tieBreakPlayerIds.includes(player.id);
    const isWinner = game.winnerIds.includes(player.id);
    const wentOutLastRound = getLastWentOut(game)?.id === player.id;
    let subline = `Seat ${index + 1}`;
    if (player.removed) {
      subline = "Removed from game";
    } else if (game.type === "phase10") {
      subline = player.completed ? "Completed Phase 10" : `Playing Phase ${player.phase}`;
    } else if (game.tieBreakPlayerIds.length && !isTiebreak) {
      subline = "Tiebreak spectator";
    }

    return `
      <div class="player-row">
        <div class="seat ${isDealer ? "seat--dealer" : ""}" title="${isDealer ? "Current dealer" : `Seat ${index + 1}`}">
          ${isDealer ? "D" : index + 1}
        </div>
        <div class="player-row__identity">
          <p class="player-row__name">
            ${escapeHtml(player.name)}
            ${isWinner ? '<span class="badge">Winner</span>' : ""}
            ${isTiebreak && game.status !== "complete" ? '<span class="badge badge--orange">Tiebreak</span>' : ""}
            ${wentOutLastRound ? '<span class="badge badge--orange">Went out</span>' : ""}
          </p>
          <p class="player-row__sub">${escapeHtml(subline)}</p>
        </div>
        <div class="player-row__score">${player.total}</div>
      </div>`;
  }

  function renderRoundEntry(game) {
    const activePlayers = activeScoringPlayers(game);
    const isPhase = game.type === "phase10";
    const automaticPhases = isPhase && phaseModeFor(game) === "automatic";

    return `
      <form id="round-form" class="panel round-card">
        <div class="round-card__head">
          <h2>Round ${game.rounds.length + 1}</h2>
          <span class="badge ${isPhase ? "" : "badge--muted"}">${
            automaticPhases ? "Everyone advances" : isPhase ? "Phase check" : "Score entry"
          }</span>
        </div>
        <p class="round-card__hint">${
          isPhase
            ? automaticPhases
              ? "Enter each player’s points and choose who went out. Everyone advances to the next phase automatically."
              : "Enter points left in each hand, then mark everyone who completed their current phase."
            : game.tieBreakPlayerIds.length
              ? "Enter this tiebreak round for the remaining players. Negative scores are allowed."
              : "Enter each player’s score for the round. Use a minus sign for deductions."
        }</p>
        <div class="score-entry-list">
          ${activePlayers.map((player) => renderScoreEntry(game, player)).join("")}
        </div>
        <p id="round-error" class="form-error" role="alert"></p>
        <button class="button button--primary" type="submit">Save round & pass the deal →</button>
      </form>`;
  }

  function renderScoreEntry(game, player) {
    const isPhase = game.type === "phase10";
    const automaticPhases = isPhase && phaseModeFor(game) === "automatic";
    return `
      <div class="score-entry ${isPhase ? "score-entry--phase" : "score-entry--rummy"}">
        <label for="score-${player.id}">
          <span class="score-entry__name">${escapeHtml(player.name)}</span>
          ${isPhase ? `<span class="score-entry__phase">Currently on Phase ${player.phase}</span>` : ""}
        </label>
        ${renderScoreControl(`score-${player.id}`, isPhase, 0, `${player.name} round score`)}
        ${
          isPhase
            ? `${
                automaticPhases
                  ? ""
                  : `<label class="round-check phase-check">
                <input name="phased-${player.id}" type="checkbox" />
                <span>Yes, ${escapeHtml(player.name)} completed Phase ${player.phase}</span>
              </label>`
              }
              <label class="round-check went-out-check">
                <input name="went-out-${player.id}" type="checkbox" />
                <span>${escapeHtml(player.name)} went out this round</span>
              </label>`
            : `<label class="round-check went-out-check">
                <input name="went-out-${player.id}" type="checkbox" />
                <span>${escapeHtml(player.name)} went out this round</span>
              </label>`
        }
      </div>`;
  }

  function renderScoreControl(id, isPhase, score, label) {
    return `<div class="score-control ${isPhase ? "" : "score-control--signed"}">
      <input class="score-input" id="${id}" name="${id}"
        type="${isPhase ? "number" : "text"}" inputmode="${isPhase ? "numeric" : "decimal"}"
        ${isPhase ? 'step="1" min="0"' : 'pattern="-?[0-9]*"'}
        value="${score}" aria-label="${escapeHtml(label)}" required />
      ${isPhase ? "" : `<button class="sign-toggle" type="button" data-score-sign="${id}"
        aria-label="Toggle score between positive and negative" title="Change score sign">+/−</button>`}
    </div>`;
  }

  function renderScoresheet(game) {
    return `<section id="scoresheet" class="panel scoresheet" aria-labelledby="scoresheet-title">
      <h2 id="scoresheet-title">Scoresheet</h2>
      ${game.rounds.length ? `
        <p class="scoresheet__hint">Select a round score to correct it.</p>
        <div class="scoresheet__scroll" role="region" aria-labelledby="scoresheet-title" tabindex="0">
          <table aria-labelledby="scoresheet-title">
            <thead><tr><th scope="col">Round</th>${game.players.map((player) => `
              <th scope="col">${escapeHtml(player.name)}${player.removed ? '<span>Removed</span>' : ""}</th>`).join("")}
            </tr></thead>
            <tbody>${game.rounds.map((round) => `
              <tr><th scope="row">${round.number}</th>
                ${game.players.map((player) => {
                  const entry = round.entries.find((item) => item.playerId === player.id);
                  return entry
                    ? `<td><button class="score-edit" type="button" data-edit-round="${round.id}" data-edit-player="${player.id}"
                        aria-label="${escapeHtml(`Edit ${player.name}’s round ${round.number} score, ${entry.score}`)}">${entry.score}</button></td>`
                    : '<td class="scoresheet__absent" aria-label="Did not play">—</td>';
                }).join("")}
              </tr>`).join("")}
            </tbody>
            <tfoot><tr><th scope="row">Total</th>${game.players.map((player) => `<td>${player.total}</td>`).join("")}</tr></tfoot>
          </table>
        </div>` : '<p class="scoresheet__hint">Round scores appear here after you save the first round.</p>'}
    </section>`;
  }

  function getLastWentOut(game) {
    if (!game.rounds.length) return null;
    const winningEntry = game.rounds.at(-1).entries.find((entry) => entry.wentOut);
    return winningEntry ? game.players.find((player) => player.id === winningEntry.playerId) || null : null;
  }

  function renderHistorySummary(game) {
    return `
      <section class="panel round-card">
        <div class="round-card__head">
          <h2>Final scorecard</h2>
          <span class="badge">Complete</span>
        </div>
        <p class="round-card__hint">${game.rounds.length} round${game.rounds.length === 1 ? "" : "s"} played. This game stays in Saved games.</p>
        <button class="button button--primary" type="button" data-action="rematch">Start rematch</button>
      </section>`;
  }

  function renderSavedGames() {
    const sorted = [...state.games].sort((a, b) => b.updatedAt - a.updatedAt);
    const inProgress = sorted.filter((game) => game.status !== "complete");
    const complete = sorted.filter((game) => game.status === "complete");
    const list = document.getElementById("saved-games-list");

    if (!sorted.length) {
      list.innerHTML = '<div class="saved-empty">No scorecards yet. Start a game to save it here.</div>';
      return;
    }

    list.innerHTML = [renderSavedSection("In progress", inProgress), renderSavedSection("Finished", complete)]
      .filter(Boolean)
      .join("");
  }

  function renderSavedSection(label, games) {
    if (!games.length) return "";
    return `
      <section class="saved-section">
        <h3>${label}</h3>
        ${games
          .map(
            (game) => `
              <div class="saved-game">
                <div>
                  <p class="saved-game__name">${escapeHtml(game.name)}</p>
                  <p class="saved-game__meta">${TYPES[game.type].label}${
                    game.type === "phase10" ? ` (${phaseModeLabel(game)})` : ""
                  } · ${game.players.map((player) => escapeHtml(player.name)).join(", ")} · ${game.rounds.length} rounds</p>
                </div>
                <button class="button button--quiet button--small" type="button" data-resume-game="${game.id}">
                  ${game.status === "complete" ? "View" : "Resume"}
                </button>
              </div>`,
          )
          .join("")}
      </section>`;
  }

  function openNewGame(type, seedNames = [], selectedPhaseMode = "automatic") {
    setupType = type;
    document.getElementById("new-game-title").textContent = `Start ${TYPES[type].label}`;
    document.getElementById("game-name").value = "";
    phaseModeField.hidden = type !== "phase10";
    phaseModeSelect.value = type === "phase10" ? selectedPhaseMode : "automatic";
    setupError.textContent = "";
    playerInputs.innerHTML = "";
    const names = seedNames.length ? seedNames : ["", ""];
    names.forEach((name) => addPlayerInput(name));
    refreshDealerOptions();
    newGameDialog.showModal();
    window.setTimeout(() => playerInputs.querySelector("input")?.focus(), 50);
  }

  function addPlayerInput(value = "") {
    if (playerInputs.children.length >= 6) return;
    const row = document.createElement("div");
    row.className = "player-input-row";
    row.innerHTML = `
      <span class="player-input-row__number">${playerInputs.children.length + 1}</span>
      <input type="text" maxlength="28" autocomplete="off" placeholder="Player name" value="${escapeHtml(value)}" required />
      <button class="remove-player" type="button" aria-label="Remove player">×</button>`;
    playerInputs.appendChild(row);
    renumberPlayerInputs();
    refreshDealerOptions();
  }

  function renumberPlayerInputs() {
    [...playerInputs.children].forEach((row, index) => {
      row.querySelector(".player-input-row__number").textContent = index + 1;
      row.querySelector(".remove-player").disabled = playerInputs.children.length <= 2;
    });
    document.getElementById("add-player").disabled = playerInputs.children.length >= 6;
  }

  function refreshDealerOptions() {
    const previous = Number(firstDealer.value) || 0;
    const values = [...playerInputs.querySelectorAll("input")].map((input, index) => input.value.trim() || `Player ${index + 1}`);
    firstDealer.innerHTML = values.map((value, index) => `<option value="${index}">${escapeHtml(value)}</option>`).join("");
    firstDealer.value = String(Math.min(previous, Math.max(values.length - 1, 0)));
  }

  function createGame(event) {
    event.preventDefault();
    const names = [...playerInputs.querySelectorAll("input")].map((input) => input.value.trim());
    const normalized = names.map(normalizeName);
    if (names.length < 2 || names.some((name) => !name)) {
      setupError.textContent = "Add names for at least two players.";
      return;
    }
    if (new Set(normalized).size !== normalized.length) {
      setupError.textContent = "Each player needs a different name.";
      return;
    }
    if (names.length > 6) {
      setupError.textContent = "A game can have up to six players.";
      return;
    }

    const players = names.map((name) => ({ id: uid(), name, total: 0, phase: 1, completed: false }));
    const dealerIndex = Number(firstDealer.value) || 0;
    const now = Date.now();
    const customName = document.getElementById("game-name").value.trim();
    const game = {
      id: uid(),
      type: setupType,
      phaseMode: setupType === "phase10" ? phaseModeSelect.value : null,
      name: customName || `${TYPES[setupType].label} · ${formatDate(now)}`,
      players,
      rounds: [],
      dealerId: players[dealerIndex].id,
      initialDealerId: players[dealerIndex].id,
      status: "active",
      winnerIds: [],
      tieBreakPlayerIds: [],
      tieBreakResolved: false,
      createdAt: now,
      updatedAt: now,
    };

    state.games.push(game);
    state.activeTab = setupType;
    state.activeGameIdByType[setupType] = game.id;
    saveState();
    newGameDialog.close();
    render();
    showToast("Game saved. You can return to it anytime.");
  }

  function seatedPlayers(game) {
    return game.players.filter((player) => !player.removed);
  }

  function activeScoringPlayers(game) {
    const players = seatedPlayers(game);
    return game.tieBreakPlayerIds.length ? players.filter((player) => game.tieBreakPlayerIds.includes(player.id)) : players;
  }

  function isValidScore(game, score) {
    return Number.isSafeInteger(score) && (game.type === "rummy" || score >= 0);
  }

  function addRound(event) {
    event.preventDefault();
    const game = getActiveGame();
    if (!game || game.status === "complete") return;
    const activePlayers = activeScoringPlayers(game);
    const error = document.getElementById("round-error");
    const entries = [];
    const wentOutIds = activePlayers
      .filter((player) => document.querySelector(`[name="went-out-${player.id}"]`)?.checked)
      .map((player) => player.id);

    if (wentOutIds.length !== 1) {
      error.textContent = "Choose exactly one player who went out this round.";
      return;
    }

    for (const player of activePlayers) {
      const scoreInput = document.getElementById(`score-${player.id}`);
      const rawScore = scoreInput?.value;
      const score = Number(rawScore);
      if (!rawScore?.trim() || !isValidScore(game, score)) {
        error.textContent = game.type === "phase10" ? "Enter a whole number of zero or more for every player." : "Enter a whole-number score for every player.";
        scoreInput?.focus();
        return;
      }
      entries.push({
        playerId: player.id,
        score,
        phased:
          game.type === "phase10"
            ? phaseModeFor(game) === "automatic" || Boolean(document.querySelector(`[name="phased-${player.id}"]`)?.checked)
            : false,
        wentOut: wentOutIds.includes(player.id),
      });
    }

    saveRoundEntries(game, entries);
    saveState();
    render();
    showToast(game.status === "complete" ? "Final round saved." : "Round saved. The deal has moved.");
  }

  function saveRoundEntries(game, entries) {
    game.rounds.push({
      id: uid(),
      number: game.rounds.length + 1,
      entries,
      dealerBeforeId: game.dealerId,
      tieBreakPlayerIds: [...game.tieBreakPlayerIds],
      timestamp: Date.now(),
    });
    recalculateGame(game);
    updateDealer(game, game.status === "active");
    syncRummyResult(game, true);
    game.updatedAt = Date.now();
  }

  function recalculateGame(game) {
    const playersById = new Map(game.players.map((player) => [player.id, player]));
    for (const player of game.players) {
      player.total = 0;
      player.phase = 1;
      player.completed = false;
    }
    for (const round of game.rounds) {
      for (const entry of round.entries) {
        const player = playersById.get(entry.playerId);
        player.total += entry.score;
        if (game.type === "phase10" && entry.phased) {
          if (player.phase === 10) player.completed = true;
          else player.phase += 1;
        }
      }
    }
    game.status = "active";
    game.winnerIds = [];
    game.tieBreakPlayerIds = [];
    game.tieBreakResolved = false;
    if (!game.rounds.length) return;
    if (game.type === "rummy") settleRummy(game);
    else settlePhase10(game);
  }

  function settleRummy(game) {
    const round = game.rounds.at(-1);
    // A played tiebreak uses its recorded roster. Older games kept it in the undo snapshot.
    const tieBreakPlayerIds = round.tieBreakPlayerIds ?? round.before?.tieBreakPlayerIds ?? [];
    const players = seatedPlayers(game);
    const finalists = players.filter((player) => tieBreakPlayerIds.includes(player.id));
    const contenders = finalists.length ? finalists : players.filter((player) => player.total >= 500);
    if (!contenders.length) return;
    const highScore = Math.max(...contenders.map((player) => player.total));
    const leaderIds = contenders.filter((player) => player.total === highScore).map((player) => player.id);
    if (leaderIds.length === 1) finishGame(game, leaderIds, finalists.length > 0);
    else game.tieBreakPlayerIds = leaderIds;
  }

  function settlePhase10(game) {
    const finishers = seatedPlayers(game).filter((player) => player.completed);
    if (!finishers.length) return;
    const lowScore = Math.min(...finishers.map((player) => player.total));
    const winners = finishers.filter((player) => player.total === lowScore);
    finishGame(game, winners.map((player) => player.id));
  }

  function finishGame(game, winnerIds, tieBreakResolved = false) {
    game.status = "complete";
    game.winnerIds = winnerIds;
    game.tieBreakPlayerIds = [];
    game.tieBreakResolved = tieBreakResolved;
  }

  function syncRummyResult(game, allowNewResult = false) {
    if (game.type !== "rummy" || game.players.length !== 2) return;
    const players = seatedPlayers(game);
    const bo = players.find((player) => normalizeName(player.name) === "bo");
    const daylene = players.find((player) => normalizeName(player.name) === "daylene");
    if (!bo || !daylene) return;
    const record = state.record;
    const previous = record.results.find((result) => result.gameId === game.id);
    const results = record.results.filter((result) => result.gameId !== game.id);
    if (game.status === "complete" && (previous || allowNewResult)) {
      const roundId = game.rounds.at(-1).id;
      const winner = game.winnerIds[0] === bo.id ? "bo" : "daylene";
      if (previous?.roundId === roundId && previous.winner === winner &&
          previous.boPoints === bo.total && previous.daylenePoints === daylene.total) return;
      results.push({
        gameId: game.id,
        roundId,
        winner,
        boPoints: bo.total,
        daylenePoints: daylene.total,
        timestamp: previous?.timestamp ?? Date.now(),
      });
    } else if (!previous) return;
    state.record = {
      boWins: results.filter((result) => result.winner === "bo").length,
      dayleneWins: results.filter((result) => result.winner === "daylene").length,
      boPoints: results.reduce((total, result) => total + result.boPoints, 0),
      daylenePoints: results.reduce((total, result) => total + result.daylenePoints, 0),
      results,
      updatedAt: Math.max(Date.now(), record.updatedAt + 1),
    };
  }

  function nextDealer(game, currentDealerId, eligibleIds) {
    const currentIndex = game.players.findIndex((player) => player.id === currentDealerId);
    for (let step = 1; step <= game.players.length; step += 1) {
      const candidate = game.players[(currentIndex + step) % game.players.length];
      if (eligibleIds.includes(candidate.id)) return candidate.id;
    }
    return currentDealerId;
  }

  function updateDealer(game, passDeal = false) {
    const eligibleIds = activeScoringPlayers(game).map((player) => player.id);
    if (passDeal || !eligibleIds.includes(game.dealerId)) {
      game.dealerId = nextDealer(game, game.dealerId, eligibleIds);
    }
  }

  function openScoreEdit(button) {
    const game = getActiveGame();
    const round = game?.rounds.find((item) => item.id === button.dataset.editRound);
    const player = game?.players.find((item) => item.id === button.dataset.editPlayer);
    const entry = round?.entries.find((item) => item.playerId === player?.id);
    if (!entry) return;
    scoreBeingEdited = { gameId: game.id, roundId: round.id, playerId: player.id };
    document.getElementById("edit-score-context").textContent = `${player.name} · Round ${round.number}`;
    document.getElementById("edit-score-control").innerHTML =
      renderScoreControl("corrected-score", game.type === "phase10", entry.score, "Corrected round score");
    document.getElementById("edit-score-error").textContent = "";
    editScoreDialog.showModal();
    document.getElementById("corrected-score").select();
  }

  function saveScoreEdit(event) {
    event.preventDefault();
    const game = getActiveGame();
    if (!game || game.id !== scoreBeingEdited?.gameId) return;
    const { roundId, playerId } = scoreBeingEdited;
    const round = game.rounds.find((item) => item.id === roundId);
    const entry = round?.entries.find((item) => item.playerId === playerId);
    if (!entry) return;
    const input = document.getElementById("corrected-score");
    const score = Number(input.value);
    if (!input.value.trim() || !isValidScore(game, score)) {
      document.getElementById("edit-score-error").textContent =
        game.type === "phase10" ? "Enter a whole number of zero or more." : "Enter a whole-number score.";
      input.focus();
      return;
    }

    editScoreDialog.close();
    if (entry.score === score) return;
    const wasComplete = game.status === "complete";
    entry.score = score;
    recalculateGame(game);
    updateDealer(game, wasComplete && game.status === "active");
    syncRummyResult(game, !wasComplete);
    game.updatedAt = Date.now();
    saveState();
    renderKeepingRoundDraft();
    const updatedCell = [...app.querySelectorAll("[data-edit-round]")].find((button) =>
      button.dataset.editRound === roundId && button.dataset.editPlayer === playerId,
    );
    updatedCell?.focus({ preventScroll: true });
    showToast(wasComplete && game.status === "active" ? "Score corrected. Game reopened." : "Score corrected.");
  }

  function openPlayerRemoval() {
    const game = getActiveGame();
    if (!game || game.status !== "active") return;
    const players = seatedPlayers(game);
    if (players.length <= 2) return;
    document.getElementById("remove-player-select").innerHTML =
      '<option value="" selected disabled>Choose a player</option>' +
      players.map((player) => `<option value="${player.id}">${escapeHtml(player.name)}</option>`).join("");
    removePlayerDialog.dataset.gameId = game.id;
    removePlayerDialog.showModal();
  }

  function removePlayer(event) {
    event.preventDefault();
    const game = getActiveGame();
    if (!game || game.id !== removePlayerDialog.dataset.gameId || game.status !== "active") return;
    const players = seatedPlayers(game);
    const playerId = document.getElementById("remove-player-select").value;
    const player = players.find((candidate) => candidate.id === playerId);
    if (!player || players.length <= 2) return;
    player.removed = true;
    recalculateGame(game);
    updateDealer(game);
    syncRummyResult(game);
    game.updatedAt = Date.now();
    saveState();
    removePlayerDialog.close();
    renderKeepingRoundDraft();
    showToast(`${player.name} was removed from the game.`);
  }

  function undoLastRound() {
    const game = getActiveGame();
    const lastRound = game?.rounds.at(-1);
    if (!game || !lastRound) return;
    game.rounds.pop();
    recalculateGame(game);
    game.dealerId = lastRound.dealerBeforeId;
    updateDealer(game);
    syncRummyResult(game);
    game.updatedAt = Date.now();
    saveState();
    render();
    showToast("Last round removed.");
  }

  function restartGame() {
    const game = getActiveGame();
    if (!game || game.status === "complete") return;
    const players = seatedPlayers(game);
    const playerIds = players.map((player) => player.id);
    if (!playerIds.includes(game.initialDealerId)) {
      game.initialDealerId = nextDealer(game, game.initialDealerId, playerIds);
    }
    game.players = players;
    game.rounds = [];
    game.dealerId = game.initialDealerId;
    recalculateGame(game);
    game.updatedAt = Date.now();
    saveState();
    confirmDialog.close();
    render();
    showToast("Game restarted with the same player order.");
  }

  function rematch() {
    const game = getActiveGame();
    if (!game) return;
    openNewGame(
      game.type,
      seatedPlayers(game).map((player) => player.name),
      game.type === "phase10" ? phaseModeFor(game) : "automatic",
    );
    document.getElementById("game-name").value = `${TYPES[game.type].label} rematch`;
  }

  function registerWebMcpTools() {
    const context = document.modelContext;
    if (!context?.registerTool) return;
    try {
      void Promise.resolve(
        context.registerTool({
          name: "read_scorecard",
          title: "Read scorecard",
          description: "Read the visible game type, active saved game, player totals, phases, dealer, and winner state.",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          annotations: { readOnlyHint: true, untrustedContentHint: false },
          execute() {
            const game = getActiveGame();
            return game
              ? {
                  type: game.type,
                  phaseMode: game.type === "phase10" ? phaseModeFor(game) : null,
                  name: game.name,
                  status: game.status,
                  round: game.rounds.length + (game.status === "complete" ? 0 : 1),
                  dealer: game.players.find((player) => player.id === game.dealerId)?.name,
                  players: game.players.map(({ name, total, phase, completed, removed }) => ({
                    name, total, phase, completed, removed: Boolean(removed),
                  })),
                  winners: game.winnerIds.map((id) => game.players.find((player) => player.id === id)?.name),
                }
              : { type: state.activeTab, status: "no_active_game" };
          },
        }),
      ).catch(() => {});
      void Promise.resolve(
        context.registerTool({
          name: "save_scorecard_round",
          title: "Save scorecard round",
          description:
            "Save one complete round for the visible game. Include every currently scoring player once; Classic Phase 10 games use phased to mark players who completed their phase.",
          inputSchema: {
            type: "object",
            properties: {
              scores: {
                type: "array",
                minItems: 1,
                maxItems: 6,
                items: {
                  type: "object",
                  properties: {
                    player: { type: "string" },
                    score: { type: "integer" },
                    phased: { type: "boolean" },
                    wentOut: { type: "boolean" },
                  },
                  required: ["player", "score"],
                  additionalProperties: false,
                },
              },
            },
            required: ["scores"],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false, untrustedContentHint: false },
          execute(input) {
            const game = getActiveGame();
            if (!game || game.status === "complete") throw new Error("There is no active game to score.");
            if (!input || !Array.isArray(input.scores)) throw new Error("Scores must be an array.");
            const activePlayers = activeScoringPlayers(game);
            if (input.scores.length !== activePlayers.length) {
              throw new Error(`Include exactly ${activePlayers.length} scoring players.`);
            }
            const seen = new Set();
            const entries = input.scores.map((item) => {
              const name = typeof item.player === "string" ? normalizeName(item.player) : "";
              const player = activePlayers.find((candidate) => normalizeName(candidate.name) === name);
              if (!player || seen.has(player.id)) throw new Error("Each active player must appear exactly once.");
              if (!isValidScore(game, item.score)) {
                throw new Error("Every score must be a valid whole number for this game.");
              }
              seen.add(player.id);
              return {
                playerId: player.id,
                score: item.score,
                phased: game.type === "phase10" && (phaseModeFor(game) === "automatic" || item.phased === true),
                wentOut: item.wentOut === true,
              };
            });
            if (entries.filter((entry) => entry.wentOut).length !== 1) {
              throw new Error("Choose exactly one player who went out this round.");
            }
            saveRoundEntries(game, entries);
            saveState();
            render();
            return {
              status: game.status,
              roundSaved: game.rounds.length,
              dealer: game.players.find((player) => player.id === game.dealerId)?.name,
              winners: game.winnerIds.map((id) => game.players.find((player) => player.id === id)?.name),
            };
          },
        }),
      ).catch(() => {});
    } catch (error) {
      // WebMCP is optional and unsupported browsers simply use the visible interface.
    }
  }

  document.addEventListener("click", (event) => {
    const signToggle = event.target.closest("[data-score-sign]");
    if (signToggle) {
      const input = document.getElementById(signToggle.dataset.scoreSign);
      if (!input) return;
      const current = input.value.trim();
      if (current.startsWith("-")) input.value = current.slice(1) || "0";
      else input.value = current === "" ? "-" : `-${current}`;
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  });

  app.addEventListener("click", (event) => {
    const scoreEdit = event.target.closest("[data-edit-round]");
    if (scoreEdit) {
      openScoreEdit(scoreEdit);
      return;
    }

    const tab = event.target.closest("[data-tab]");
    if (tab) {
      state.activeTab = tab.dataset.tab;
      saveState();
      render();
      return;
    }

    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "new-game") openNewGame(state.activeTab);
    if (action === "saved-games") {
      renderSavedGames();
      savedGamesDialog.showModal();
    }
    if (action === "undo-round") undoLastRound();
    if (action === "remove-player") openPlayerRemoval();
    if (action === "restart") confirmDialog.showModal();
    if (action === "rematch") rematch();
  });

  app.addEventListener("submit", (event) => {
    if (event.target.id === "round-form") addRound(event);
  });

  document.addEventListener("click", (event) => {
    const closeButton = event.target.closest("[data-close-dialog]");
    if (closeButton) document.getElementById(closeButton.dataset.closeDialog)?.close();

    const resumeButton = event.target.closest("[data-resume-game]");
    if (resumeButton) {
      const game = state.games.find((candidate) => candidate.id === resumeButton.dataset.resumeGame);
      if (!game) return;
      state.activeTab = game.type;
      state.activeGameIdByType[game.type] = game.id;
      saveState();
      savedGamesDialog.close();
      render();
    }
  });

  document.getElementById("new-game-form").addEventListener("submit", createGame);
  document.getElementById("edit-score-form").addEventListener("submit", saveScoreEdit);
  document.getElementById("remove-player-form").addEventListener("submit", removePlayer);
  document.getElementById("add-player").addEventListener("click", () => addPlayerInput());
  document.getElementById("confirm-restart").addEventListener("click", restartGame);
  playerInputs.addEventListener("input", refreshDealerOptions);
  playerInputs.addEventListener("click", (event) => {
    const remove = event.target.closest(".remove-player");
    if (!remove || playerInputs.children.length <= 2) return;
    remove.closest(".player-input-row").remove();
    renumberPlayerInputs();
    refreshDealerOptions();
  });

  render();
  registerWebMcpTools();
  loadSharedRecord();
  window.addEventListener("online", loadSharedRecord);
  window.addEventListener("offline", () => setCloudStatus("offline"));
  if (recordWasCleared) showToast("Bo and Daylene’s record was cleared.");
})();
