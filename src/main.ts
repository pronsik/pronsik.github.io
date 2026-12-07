import "./style.css";
import {
  ref, get, set, update, onValue,
  runTransaction, push, remove
} from "firebase/database";
import { db, ensureSignedIn } from "./firebase";

const MASTER_UID = "tInFWOAhW7akV3TCKcTUgxNv7yp2";
type XOState = { board: ("" | "X" | "O")[]; turn: "X" | "O"; winner: "" | "X" | "O" | "draw"; moves: number; updatedAt: number };
type BattleDifficulty = "easy" | "medium" | "hard";
type BattleshipState = {
  phase: "placing" | "playing" | "finished";
  difficulty: BattleDifficulty;
  playerShips: number[][];
  aiShips: number[][];
  playerShots: string[];
  aiShots: string[];
  turn: "player" | "ai";
  winner: "" | "player" | "ai";
  updatedAt: number;
};
type Lobby = {
  owner: string; ownerName: string; name: string; createdAt: number; lastUsedAt: number;
  guestUid?: string; guestName?: string; selectedGame: "xo" | "battleship";
  accessMode?: "obs-only" | "two-player"; battleMode?: "ai" | "two-player";
  aiDifficulty?: BattleDifficulty; status: "waiting" | "playing" | "finished";
  gameState?: XOState | BattleshipState;
};
let uid = "";
let activeLobbyId = "";
let activeLobby: Lobby | null = null;
let stopLobbyListener: (() => void) | null = null;
let placementHorizontal = true;
let aiTurnTimer: ReturnType<typeof setTimeout> | null = null;
let aiTurnScheduledKey = "";
const AI_THINK_DELAY_MS = 3000;

const app = document.querySelector<HTMLDivElement>("#app")!;
const params = new URLSearchParams(location.search);
const inviteId = params.get("invite");
const obsId = params.get("obs");
const lobbyId = inviteId || obsId || params.get("lobby");

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!));
}
function makeLink(query: string, id: string): string { return `${location.origin}${location.pathname}?${query}=${encodeURIComponent(id)}`; }
function copyText(value: string): void {
  void navigator.clipboard.writeText(value).then(() => alert("Ссылка скопирована"), () => prompt("Скопируй ссылку:", value));
}
function formatDate(value?: number): string { return value ? new Date(value).toLocaleString("ru-RU") : "Пока не использовалась"; }

async function start(): Promise<void> {
  app.innerHTML = `<main class="wrap"><section class="panel">Подключение к Firebase…</section></main>`;
  try {
    uid = await Promise.race([ensureSignedIn(), new Promise<string>((_, reject) => setTimeout(() => reject(new Error("Firebase не ответил за 15 секунд. Проверь подключение к интернету и доступность анонимной авторизации в Firebase Console.")), 15000))]);
    if (obsId) watchLobby(obsId, true);
    else if (inviteId) await joinLobby(inviteId);
    else if (lobbyId) watchLobby(lobbyId, false);
    else renderHome();
  } catch (error) { renderError(error instanceof Error ? error.message : "Ошибка подключения"); }
}

function renderHome(): void {
  app.innerHTML = `
    <main class="wrap"><header><h1>Pronsik Mini Games</h1><p>Лобби и мини-игры для стримов</p></header>
    <section class="panel"><h2>Создать лобби</h2><label>Имя модератора<input id="ownerName" maxlength="32" placeholder="Например, Alex"></label><label>Название комнаты<input id="lobbyName" maxlength="48" placeholder="Комната стрима"></label><button id="create" class="primary">Создать лобби</button></section>
    <section class="panel"><h2>Мои комнаты</h2><div id="myRooms">Загрузка…</div></section>
    ${uid === MASTER_UID ? `<section class="panel"><h2>Панель владельца</h2><div id="allRooms">Загрузка комнат…</div></section>` : ""}</main>`;
  document.querySelector<HTMLButtonElement>("#create")!.onclick = () => {
    const ownerName = document.querySelector<HTMLInputElement>("#ownerName")!.value.trim();
    const name = document.querySelector<HTMLInputElement>("#lobbyName")!.value.trim();
    if (!ownerName || !name) return alert("Заполни имя модератора и название комнаты.");
    const modal = document.createElement("div"); modal.className = "modal-backdrop";
    modal.innerHTML = "<section class='modal-card'><button class='modal-close' id='closeMode'>×</button><div class='section-kicker'>ШАГ 2 · ВЫБОР РЕЖИМА</div><h2>Во что играем?</h2><p class='muted'>Выбери игру и формат комнаты.</p><div class='game-options'><button type='button' class='game-option selected' data-game='xo'><span class='game-emoji'>✕ ○</span><strong>Крестики-нолики</strong><small>Для стрима и игры на двоих</small></button><button type='button' class='game-option' data-game='battleship'><span class='game-emoji'>⚓</span><strong>Морской бой</strong><small>Игра против компьютера</small></button></div><div id='xoModes' class='mode-options'><div class='section-kicker'>ФОРМАТ КОМНАТЫ</div><label class='mode-option'><input type='radio' name='xoMode' value='obs-only' checked><span><b>Одиночная — только OBS</b><small>Без приглашения второго игрока.</small></span></label><label class='mode-option'><input type='radio' name='xoMode' value='two-player'><span><b>На двоих</b><small>Создатель и один приглашённый игрок.</small></span></label></div><div id='battleModes' class='mode-options' hidden><div class='section-kicker'>РЕЖИМ МОРСКОГО БОЯ</div><label class='mode-option'><input type='radio' name='battleMode' value='ai' checked><span><b>Против ИИ</b><small>Играешь против компьютера.</small></span></label><label class='mode-option'><input type='radio' name='battleMode' value='two-player' disabled><span><b>На двоих</b><small>Пока недоступен. Сейчас можно играть только против ИИ.</small></span></label><div class='section-kicker'>СЛОЖНОСТЬ</div><label class='mode-option'><input type='radio' name='aiDifficulty' value='easy' checked><span><b>Лёгкая</b><small>Случайные выстрелы.</small></span></label><label class='mode-option'><input type='radio' name='aiDifficulty' value='medium'><span><b>Средняя</b><small>После попадания проверяет соседние клетки.</small></span></label><label class='mode-option'><input type='radio' name='aiDifficulty' value='hard'><span><b>Сложная</b><small>Использует простую тактику добивания и шахматный поиск.</small></span></label></div><p id='battleNote' class='mode-note' hidden>Выбери режим и сложность компьютера.</p><button id='confirmMode' class='primary create-button'>Создать комнату →</button></section>";
    document.body.appendChild(modal); let game: Lobby["selectedGame"] = "xo";
    const modeBox = modal.querySelector<HTMLDivElement>("#xoModes")!; const note = modal.querySelector<HTMLParagraphElement>("#battleNote")!; const battleModes = modal.querySelector<HTMLDivElement>("#battleModes")!;
    modal.querySelectorAll<HTMLButtonElement>("[data-game]").forEach(button => button.onclick = () => { game = button.dataset.game as Lobby["selectedGame"]; modal.querySelectorAll("[data-game]").forEach(item => item.classList.toggle("selected", item === button)); modeBox.hidden = game !== "xo"; battleModes.hidden = game !== "battleship"; note.hidden = game !== "battleship"; });
    modal.querySelector<HTMLButtonElement>("#closeMode")!.onclick = () => modal.remove();
    modal.querySelector<HTMLButtonElement>("#confirmMode")!.onclick = () => { const mode = game === "xo" ? (modal.querySelector<HTMLInputElement>("input[name='xoMode']:checked")?.value || "obs-only") : "obs-only"; const battleMode = modal.querySelector<HTMLInputElement>("input[name='battleMode']:checked")?.value || "ai"; const difficulty = (modal.querySelector<HTMLInputElement>("input[name='aiDifficulty']:checked")?.value || "easy") as BattleDifficulty; modal.remove(); void createLobby(game, mode as "obs-only" | "two-player", battleMode as "ai" | "two-player", difficulty).catch(error => alert("Не удалось создать лобби: " + (error instanceof Error ? error.message : String(error)))); };
  };
  void loadMyRooms(); if (uid === MASTER_UID) void loadAllRooms();
}

async function createLobby(selectedGame: Lobby["selectedGame"], accessMode: "obs-only" | "two-player", battleMode: "ai" | "two-player" = "ai", difficulty: BattleDifficulty = "easy"): Promise<void> {
  const ownerName = (document.querySelector<HTMLInputElement>("#ownerName")!.value || "").trim(); const name = (document.querySelector<HTMLInputElement>("#lobbyName")!.value || "").trim();
  if (!ownerName || !name) return alert("Заполни имя модератора и название комнаты.");
  const newRef = push(ref(db, "lobbies")); const key = newRef.key; if (!key) throw new Error("Не удалось создать ID комнаты"); const now = Date.now();
  const lobby: Lobby = { owner: uid, ownerName, name, createdAt: now, lastUsedAt: now, selectedGame, accessMode, battleMode, aiDifficulty: difficulty, status: "waiting", ...(selectedGame === "xo" ? { gameState: { board: Array(9).fill(""), turn: "X" as const, winner: "" as const, moves: 0, updatedAt: now } } : {}), ...(selectedGame === "battleship" ? { gameState: createBattleshipState(difficulty, now) } : {}) };
  try { await set(ref(db, `lobbies/${key}`), lobby); } catch (error) { const message = error instanceof Error ? error.message : String(error); if (message.includes("PERMISSION_DENIED")) throw new Error("Firebase запретил запись в /lobbies. Опубликуй актуальные Rules из database.rules.json в Firebase Console → Realtime Database → Rules."); throw error; }
  try { await set(ref(db, `userLobbies/${uid}/${key}`), true); } catch (error) { try { await remove(ref(db, `lobbies/${key}`)); } catch { /* rules may deny cleanup */ } const message = error instanceof Error ? error.message : String(error); if (message.includes("PERMISSION_DENIED")) throw new Error("Комната создана, но Firebase запретил запись в /userLobbies. Опубликуй актуальные Rules из database.rules.json в Firebase Console → Realtime Database → Rules."); throw error; }
  location.href = `?lobby=${encodeURIComponent(key)}`;
}
async function loadMyRooms(): Promise<void> {
  const node = document.querySelector<HTMLDivElement>("#myRooms"); if (!node) return; node.textContent = "Загрузка…";
  try { const indexSnap = await get(ref(db, `userLobbies/${uid}`)); const ids = indexSnap.exists() ? Object.keys(indexSnap.val() as Record<string, boolean>) : []; const rooms = await Promise.all(ids.map(async id => { const snap = await get(ref(db, `lobbies/${id}`)); return snap.exists() ? { id, room: snap.val() as Lobby } : null; })); const rows = rooms.filter((item): item is { id: string; room: Lobby } => !!item && item.room.owner === uid).map(({ id, room }) => `<article class="room"><b>${escapeHtml(room.name)}</b><small>Игра: ${room.selectedGame === "xo" ? "Крестики-нолики" : "Морской бой"}</small><small>Модератор: ${escapeHtml(room.ownerName)}</small><small>Последнее использование: ${formatDate(room.lastUsedAt)}</small><a class="button" href="?lobby=${encodeURIComponent(id)}">Открыть управление</a><button data-copy-invite="${id}">Скопировать приглашение</button><button data-copy-obs="${id}">Скопировать OBS</button></article>`); node.innerHTML = rows.join("") || "<p>У тебя пока нет лобби.</p>"; node.querySelectorAll<HTMLButtonElement>("[data-copy-invite]").forEach(b => b.onclick = () => copyText(makeLink("invite", b.dataset.copyInvite!))); node.querySelectorAll<HTMLButtonElement>("[data-copy-obs]").forEach(b => b.onclick = () => copyText(makeLink("obs", b.dataset.copyObs!))); } catch (error) { node.innerHTML = `<p class="error">Не удалось загрузить комнаты: ${escapeHtml(error instanceof Error ? error.message : String(error))}</p>`; }
}
async function loadAllRooms(): Promise<void> {
  const node = document.querySelector<HTMLDivElement>("#allRooms"); if (!node) return;
  try { const snap = await get(ref(db, "lobbies")); const rows: string[] = []; snap.forEach(child => { const room = child.val() as Lobby; rows.push(`<article class="room"><b>${escapeHtml(room.name)}</b><small>Создатель: ${escapeHtml(room.ownerName)} · UID: ${escapeHtml(room.owner)}</small><small>Последнее использование: ${formatDate(room.lastUsedAt)}</small><button data-delete-lobby="${child.key}">Удалить лобби</button></article>`); }); node.innerHTML = rows.join("") || "<p>Лобби пока не созданы.</p>"; node.querySelectorAll<HTMLButtonElement>("[data-delete-lobby]").forEach(b => b.onclick = () => void deleteLobby(b.dataset.deleteLobby!)); } catch (error) { node.innerHTML = `<p class="error">Не удалось загрузить все комнаты: ${escapeHtml(error instanceof Error ? error.message : String(error))}</p>`; }
}
async function deleteLobby(id: string): Promise<void> {
  if (uid !== MASTER_UID && activeLobby?.owner !== uid) return; if (!confirm("Удалить это лобби и его данные?")) return;
  await update(ref(db), { [`lobbies/${id}`]: null, [`userLobbies/${activeLobby?.owner || uid}/${id}`]: null }); if (!lobbyId) { await loadAllRooms(); await loadMyRooms(); }
}
async function joinLobby(id: string): Promise<void> {
  const lobbyRef = ref(db, `lobbies/${id}`); const snap = await get(lobbyRef); if (!snap.exists()) return renderError("Лобби не найдено."); const room = snap.val() as Lobby;
  if (room.accessMode === "obs-only") return renderError("Это одиночная комната: доступна только создателю и OBS."); if (room.owner === uid) { location.href = `?lobby=${encodeURIComponent(id)}`; return; }
  const guestRef = ref(db, `lobbies/${id}/guestUid`); const claim = await runTransaction(guestRef, current => { if (current === null || current === uid) return uid; return; }); if (!claim.committed) return renderError("Место второго игрока уже занято."); location.href = `?lobby=${encodeURIComponent(id)}`;
}
function watchLobby(id: string, readOnly: boolean): void {
  activeLobbyId = id; let markedOpen = false; if (stopLobbyListener) stopLobbyListener();
  stopLobbyListener = onValue(ref(db, `lobbies/${id}`), snap => { if (!snap.exists()) return renderError("Это лобби удалено или не существует."); activeLobby = snap.val() as Lobby; const isOwner = activeLobby.owner === uid; const isGuest = activeLobby.guestUid === uid; if (!readOnly && !isOwner && !isGuest) { renderError("У тебя нет доступа к управлению этой комнатой."); return; } if (!readOnly && isOwner && !markedOpen) { markedOpen = true; void update(ref(db, `lobbies/${id}`), { lastUsedAt: Date.now() }); } renderLobby(activeLobby, isOwner, isGuest, readOnly); }, error => renderError(error.message));
}
function xoWinner(board: ("" | "X" | "O")[]): "" | "X" | "O" | "draw" {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]]; for (const [a,b,c] of lines) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a]; return board.every(Boolean) ? "draw" : "";
}
async function makeXOMove(index: number, isOwner: boolean, isGuest: boolean): Promise<void> {
  const room = activeLobby; if (!room || room.selectedGame !== "xo") return; const solo = room.accessMode === "obs-only";
  await runTransaction(ref(db, "lobbies/" + activeLobbyId + "/gameState"), (current: XOState | null) => { current = current || { board: Array(9).fill(""), turn: "X", winner: "", moves: 0, updatedAt: Date.now() }; if (current.winner || current.board[index]) return; if (solo ? !isOwner : (current.turn === "X" ? !isOwner : !isGuest)) return; const board = [...current.board]; board[index] = current.turn; const winner = xoWinner(board); return { board, turn: current.turn === "X" ? "O" : "X", winner, moves: current.moves + 1, updatedAt: Date.now() }; });
}
async function resetXO(): Promise<void> { if (!activeLobby || activeLobby.selectedGame !== "xo") return; await set(ref(db, "lobbies/" + activeLobbyId + "/gameState"), { board: Array(9).fill(""), turn: "X", winner: "", moves: 0, updatedAt: Date.now() }); }
function xoBoardHtml(state: XOState, interactive: boolean): string { return '<div class="xo-board">' + state.board.map((cell, index) => interactive ? '<button class="xo-cell" data-xo-cell="' + index + '"' + (cell || state.winner ? " disabled" : "") + '>' + (cell || "") + '</button>' : '<div class="xo-cell">' + (cell || "") + '</div>').join("") + '</div>'; }
function xoStatus(state: XOState): string { if (state.winner === "draw") return "Ничья"; if (state.winner) return "Победа: " + (state.winner === "X" ? "❌ Крестики" : "⭕ Нолики"); return "Сейчас ходят: " + (state.turn === "X" ? "❌ Крестики" : "⭕ Нолики"); }

const FLEET = [4, 3, 3, 2, 2, 2, 1, 1, 1, 1];
function neighbors(index: number): number[] { const x = index % 10, y = Math.floor(index / 10), out: number[] = []; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if (nx >= 0 && nx < 10 && ny >= 0 && ny < 10 && (dx || dy)) out.push(ny * 10 + nx); } return out; }
function makeFleet(): number[][] {
  for (let restart = 0; restart < 80; restart++) { const occupied = new Set<number>(), ships: number[][] = []; let complete = true; for (const length of FLEET) { let placed = false; for (let attempt = 0; attempt < 500 && !placed; attempt++) { const horizontal = Math.random() < .5; const x = Math.floor(Math.random() * (horizontal ? 11 - length : 10)); const y = Math.floor(Math.random() * (horizontal ? 10 : 11 - length)); const cells = Array.from({length}, (_, i) => (y + (horizontal ? 0 : i)) * 10 + x + (horizontal ? i : 0)); if (cells.some(c => occupied.has(c) || neighbors(c).some(n => occupied.has(n)))) continue; cells.forEach(c => occupied.add(c)); ships.push(cells); placed = true; } if (!placed) { complete = false; break; } } if (complete) return ships; }
  return [[0,1,2,3],[5,6,7],[20,21,22],[24,25],[27],[29],[40,41],[43,44],[46],[48]];
}
function createBattleshipState(difficulty: BattleDifficulty, now = Date.now()): BattleshipState { return { phase: "placing", difficulty, playerShips: [], aiShips: makeFleet(), playerShots: [], aiShots: [], turn: "player", winner: "", updatedAt: now }; }
function normalizeBattleshipState(raw: unknown, difficulty: BattleDifficulty = "easy"): BattleshipState {
  const value = raw && typeof raw === "object" ? raw as Partial<BattleshipState> : {};
  const validShips = (ships: unknown): ships is number[][] => Array.isArray(ships) && ships.length === FLEET.length && ships.every((ship, i) => Array.isArray(ship) && ship.length === FLEET[i] && ship.every(cell => Number.isInteger(cell) && cell >= 0 && cell < 100));
  const validShots = (shots: unknown): shots is string[] => Array.isArray(shots) && shots.every(cell => (typeof cell === "string" || typeof cell === "number") && Number.isInteger(Number(cell)) && Number(cell) >= 0 && Number(cell) < 100);
  const safeDifficulty: BattleDifficulty = value.difficulty === "medium" || value.difficulty === "hard" || value.difficulty === "easy" ? value.difficulty : difficulty;
  return { phase: value.phase === "finished" ? "finished" : value.phase === "placing" ? "placing" : "playing", difficulty: safeDifficulty, playerShips: value.phase === "placing" && Array.isArray(value.playerShips) ? value.playerShips as number[][] : validShips(value.playerShips) ? value.playerShips : makeFleet(), aiShips: validShips(value.aiShips) ? value.aiShips : makeFleet(), playerShots: validShots(value.playerShots) ? value.playerShots.map(String) : [], aiShots: validShots(value.aiShots) ? value.aiShots.map(String) : [], turn: value.turn === "ai" ? "ai" : "player", winner: value.winner === "player" || value.winner === "ai" ? value.winner : "", updatedAt: typeof value.updatedAt === "number" ? value.updatedAt : Date.now() };
}
function shotResult(ships: number[][], shots: string[], cell: number): "miss" | "hit" | "sunk" {
  const ship = ships.find(item => item.includes(cell)); if (!ship) return "miss"; return ship.every(c => shots.includes(String(c))) ? "sunk" : "hit";
}
function allSunk(ships: number[][], shots: string[]): boolean { return ships.every(ship => ship.every(cell => shots.includes(String(cell)))); }
function chooseAiShot(state: BattleshipState): number {
  const used = new Set(state.aiShots.map(Number)); const available = Array.from({length: 100}, (_, i) => i).filter(i => !used.has(i));
  // Продолжаем добивать только те корабли, по которым уже есть попадания,
  // но которые ещё не потоплены полностью.
  const activeHits = state.aiShots.map(Number).filter(i => {
    const ship = state.playerShips.find(item => item.includes(i));
    return !!ship && !ship.every(cell => used.has(cell));
  });
  if (state.difficulty !== "easy" && activeHits.length) {
    const candidates = [...new Set(activeHits.flatMap(neighbors))].filter(i => !used.has(i));
    if (candidates.length) return candidates[Math.floor(Math.random() * candidates.length)];
  }
  if (state.difficulty === "hard") { const parity = available.filter(i => ((i % 10) + Math.floor(i / 10)) % 2 === 0); if (parity.length) return parity[Math.floor(Math.random() * parity.length)]; }
  return available[Math.floor(Math.random() * available.length)];
}
async function fireAt(cell: number): Promise<void> {
  if (!activeLobby || activeLobby.selectedGame !== "battleship" || activeLobby.owner !== uid) return;
  await runTransaction(ref(db, "lobbies/" + activeLobbyId + "/gameState"), (raw: BattleshipState | null) => {
    if (!raw) return; const state = normalizeBattleshipState(raw, activeLobby?.aiDifficulty || "easy");
    if (state.phase !== "playing" || state.turn !== "player" || state.playerShots.includes(String(cell))) return;
    state.playerShots = [...state.playerShots, String(cell)]; state.updatedAt = Date.now();
    if (allSunk(state.aiShips, state.playerShots)) return {...state, phase: "finished", winner: "player"};
    // В классическом морском бое попадание даёт ещё один выстрел.
    state.turn = shotResult(state.aiShips, state.playerShots, cell) === "miss" ? "ai" : "player";
    return state;
  });
}
async function performAiShot(lobbyIdForShot: string): Promise<void> {
  await runTransaction(ref(db, "lobbies/" + lobbyIdForShot + "/gameState"), (raw: BattleshipState | null) => {
    if (!raw) return; const state = normalizeBattleshipState(raw, activeLobby?.aiDifficulty || "easy");
    if (state.phase !== "playing" || state.turn !== "ai" || allSunk(state.playerShips, state.aiShots)) return;
    const cell = chooseAiShot(state); state.aiShots = [...state.aiShots, String(cell)]; state.updatedAt = Date.now();
    if (allSunk(state.playerShips, state.aiShots)) return {...state, phase: "finished", winner: "ai", turn: "ai"};
    // Компьютер тоже продолжает стрелять, пока попадает; после промаха ход возвращается игроку.
    state.turn = shotResult(state.playerShips, state.aiShots, cell) === "miss" ? "player" : "ai";
    return state;
  });
}
function scheduleAiTurn(state: BattleshipState): void {
  if (state.phase !== "playing" || state.turn !== "ai" || activeLobby?.owner !== uid) { if (aiTurnTimer) clearTimeout(aiTurnTimer); aiTurnTimer = null; aiTurnScheduledKey = ""; return; }
  const key = `${activeLobbyId}:${state.aiShots.length}:${state.updatedAt}`;
  if (aiTurnScheduledKey === key) return;
  if (aiTurnTimer) clearTimeout(aiTurnTimer);
  aiTurnScheduledKey = key;
  const currentLobbyId = activeLobbyId;
  aiTurnTimer = setTimeout(() => { aiTurnTimer = null; void performAiShot(currentLobbyId).catch(error => console.error("Ошибка хода компьютера:", error)); }, AI_THINK_DELAY_MS);
}
async function resetBattleship(): Promise<void> { if (!activeLobby || activeLobby.owner !== uid) return; if (aiTurnTimer) clearTimeout(aiTurnTimer); aiTurnTimer = null; aiTurnScheduledKey = ""; await set(ref(db, "lobbies/" + activeLobbyId + "/gameState"), createBattleshipState(activeLobby.aiDifficulty || "easy")); }

function placementGridHtml(ships: number[][]): string { const occupied = new Set(ships.flat()); return '<div class="battle-grid placement-grid">' + Array.from({length: 100}, (_, cell) => '<button class="battle-cell ' + (occupied.has(cell) ? 'ship' : '') + '" data-place="' + cell + '">' + (occupied.has(cell) ? '⚓' : '') + '</button>').join('') + '</div>'; }
function canPlaceShip(existing: number[][], start: number, length: number, horizontal: boolean): number[] | null {
  const x = start % 10, y = Math.floor(start / 10); if ((horizontal && x + length > 10) || (!horizontal && y + length > 10)) return null;
  const cells = Array.from({length}, (_, i) => horizontal ? y * 10 + x + i : (y + i) * 10 + x); const occupied = new Set(existing.flat()); if (cells.some(cell => occupied.has(cell) || neighbors(cell).some(n => occupied.has(n)))) return null; return cells;
}
async function placeShipAt(start: number): Promise<void> {
  if (!activeLobby || activeLobby.owner !== uid) return;
  await runTransaction(ref(db, "lobbies/" + activeLobbyId + "/gameState"), current => { if (!current || current.phase !== "placing" || !Array.isArray(current.playerShips)) return; const placed = current.playerShips as number[][]; const length = FLEET[placed.length]; if (!length) return; const cells = canPlaceShip(placed, start, length, placementHorizontal); if (!cells) return; const next = [...placed, cells]; return {...current, playerShips: next, phase: next.length === FLEET.length ? "playing" : "placing", updatedAt: Date.now()}; });
}
async function randomizePlayerFleet(): Promise<void> { if (!activeLobby || activeLobby.owner !== uid) return; await runTransaction(ref(db, "lobbies/" + activeLobbyId + "/gameState"), current => { if (!current || current.phase !== "placing") return; return {...current, playerShips: makeFleet(), phase: "playing", updatedAt: Date.now()}; }); }
function battleGrid(ships: number[][], shots: string[], isTarget: boolean, interactive: boolean): string {
  const shipCells = new Set(ships.flat()); const shotSet = new Set(shots.map(Number)); const latestShot = shots.length ? Number(shots[shots.length - 1]) : -1;
  return '<div class="battle-grid">' + Array.from({length: 100}, (_, cell) => { const hit = shotSet.has(cell), occupied = shipCells.has(cell), ship = occupied ? ships.find(item => item.includes(cell)) : undefined; const sunk = !!ship && hit && ship.every(c => shotSet.has(c)); let shipShape = ""; if (ship) { const horizontal = ship.length < 2 || Math.floor(ship[0] / 10) === Math.floor(ship[1] / 10); const position = ship.indexOf(cell); shipShape = " ship " + (horizontal ? "horizontal" : "vertical") + (position === 0 ? " ship-start" : position === ship.length - 1 ? " ship-end" : " ship-middle"); } const cls = (hit ? (occupied ? "hit" + (sunk ? " sunk" : "") : "miss") : (!isTarget && occupied ? shipShape : "")) + (cell === latestShot ? " shot-new" : ""); const content = hit ? (occupied ? (sunk ? "✹" : "×") : "·") : ""; return interactive && isTarget ? '<button class="battle-cell ' + cls + '" data-fire="' + cell + '"' + (hit ? " disabled" : "") + '>' + content + '</button>' : '<div class="battle-cell ' + cls + '">' + content + '</div>'; }).join("") + '</div>';
}
function battleStatus(state: BattleshipState): string { if (state.winner === "player") return "Победа! Все корабли противника потоплены."; if (state.winner === "ai") return "Компьютер победил. Попробуй ещё раз!"; if (state.phase === "placing") return "Модератор расставляет корабли."; return state.turn === "player" ? "Твой ход — выбери клетку на поле противника." : "Компьютер думает…"; }
function battleStats(state: BattleshipState): string { const sunkPlayer = state.playerShips.filter(ship => ship.every(c => state.aiShots.includes(String(c)))).length; const sunkAi = state.aiShips.filter(ship => ship.every(c => state.playerShots.includes(String(c)))).length; return '<p class="battle-stats">Потоплено: ты — ' + sunkAi + '/10 · ИИ — ' + sunkPlayer + '/10</p>'; }

function renderLobby(room: Lobby, isOwner: boolean, isGuest: boolean, readOnly: boolean): void {
  const invite = makeLink("invite", activeLobbyId), obs = makeLink("obs", activeLobbyId);
  const gameState: XOState = room.selectedGame === "xo" ? (room.gameState as XOState || {board: Array(9).fill(""), turn: "X", winner: "", moves: 0, updatedAt: 0}) : ({} as XOState);
  const battleState = room.selectedGame === "battleship" ? normalizeBattleshipState(room.gameState, room.aiDifficulty || "easy") : null;
  if (battleState && !readOnly && isOwner) scheduleAiTurn(battleState);
  if (readOnly) {
    document.body.classList.add("obs-page");
    if (room.selectedGame === "xo") app.innerHTML = '<main class="overlay xo-overlay"><h2>' + escapeHtml(room.name) + '</h2><p class="overlay-game">КРЕСТИКИ-НОЛИКИ</p>' + xoBoardHtml(gameState, false) + '<p class="overlay-status">' + xoStatus(gameState) + '</p><small>Ходов: ' + gameState.moves + ' · OBS</small></main>';
    else app.innerHTML = '<main class="overlay battle-overlay"><h2>' + escapeHtml(room.name) + '</h2><p class="overlay-game">МОРСКОЙ БОЙ · ПРОТИВ ИИ</p><p class="overlay-status">' + battleStatus(battleState!) + '</p>' + battleStats(battleState!) + '<div class="battle-boards"><section><b>ТВОЁ ПОЛЕ</b>' + battleGrid(battleState!.playerShips, battleState!.aiShots, false, false) + '</section><section><b>ПОЛЕ ПРОТИВНИКА</b>' + battleGrid(battleState!.aiShips, battleState!.playerShots, true, false) + '</section></div><small>OBS · прозрачный фон</small></main>';
    return;
  }
  document.body.classList.remove("obs-page");
  if (room.selectedGame === "battleship" && battleState?.phase === "placing" && isOwner) {
    const nextLength = FLEET[battleState.playerShips.length];
    app.innerHTML = '<main class="wrap"><a href="' + location.pathname + '">← Все комнаты</a><header><h1>' + escapeHtml(room.name) + '</h1><p>Расстановка флота перед игрой</p></header><section class="panel placement-panel"><h2>Расставь корабли</h2><p class="overlay-status">Осталось кораблей: ' + (FLEET.length - battleState.playerShips.length) + ' · Текущий: ' + (nextLength ? nextLength + ' палубы' : 'готово') + '</p><p class="muted">Кликни по клетке для размещения. Корабли не должны соприкасаться, даже по диагонали.</p><div class="placement-toolbar"><button id="rotateShip">Повернуть: ' + (placementHorizontal ? 'горизонтально' : 'вертикально') + '</button><button id="randomFleet" class="primary">Расставить случайно</button></div>' + placementGridHtml(battleState.playerShips) + '</section></main>';
    document.querySelector<HTMLButtonElement>("#rotateShip")!.onclick = () => { placementHorizontal = !placementHorizontal; renderLobby(room, isOwner, isGuest, readOnly); }; document.querySelector<HTMLButtonElement>("#randomFleet")!.onclick = () => void randomizePlayerFleet(); document.querySelectorAll<HTMLButtonElement>("[data-place]").forEach(button => button.onclick = () => void placeShipAt(Number(button.dataset.place))); return;
  }
  app.innerHTML = '<main class="wrap"><a href="' + location.pathname + '">← Все комнаты</a><header><h1>' + escapeHtml(room.name) + '</h1><p>Создатель: ' + escapeHtml(room.ownerName) + '</p></header><section class="panel"><h2>Ссылки комнаты</h2>' + (room.accessMode === "obs-only" ? '<p class="notice">Одиночная комната — приглашение второго игрока отключено.</p>' : '<p>Приглашение для второго игрока</p><code>' + escapeHtml(invite) + '</code><button id="copyInvite">Скопировать приглашение</button>') + '<p>OBS — только просмотр</p><code>' + escapeHtml(obs) + '</code><button id="copyObs">Скопировать OBS-ссылку</button></section><section class="panel"><h2>Игроки</h2><p>Создатель: ' + escapeHtml(room.ownerName) + '</p>' + (room.accessMode === "obs-only" ? '<p class="notice">Одиночный режим — модератор управляет обоими символами.</p>' : '<p>Второй игрок: ' + (room.guestUid ? escapeHtml(room.guestName || "Подключён") : "Ожидаем приглашённого") + '</p>') + '<p>Последняя активность: ' + formatDate(room.lastUsedAt) + '</p></section><section class="panel"><h2>' + (room.selectedGame === "xo" ? "Крестики-нолики" : "Морской бой") + '</h2>' + (room.selectedGame === "xo" ? '<p class="overlay-status">' + xoStatus(gameState) + '</p>' + xoBoardHtml(gameState, true) + '<p>Ходов: ' + gameState.moves + '</p>' + (isOwner ? '<button id="resetXO" class="primary">Начать заново</button>' : '') + (room.accessMode === "obs-only" ? '<p class="muted">В одиночном режиме модератор по очереди ставит X и O.</p>' : '') : '<p class="notice">Режим: против компьютера · сложность: ' + ({easy:"лёгкая",medium:"средняя",hard:"сложная"}[room.aiDifficulty || "easy"]) + '</p><p class="overlay-status">' + battleStatus(battleState!) + '</p>' + battleStats(battleState!) + '<div class="battle-boards"><section><b>ТВОЁ ПОЛЕ</b>' + battleGrid(battleState!.playerShips, battleState!.aiShots, false, false) + '</section><section><b>ПОЛЕ ПРОТИВНИКА</b>' + battleGrid(battleState!.aiShips, battleState!.playerShots, true, isOwner && battleState!.turn === "player" && !battleState!.winner) + '</section></div>' + (isOwner ? '<button id="resetBattle" class="primary">Новая игра</button>' : '')) + '</section>' + (isOwner ? '<section class="panel"><button id="delete" class="danger">Удалить лобби</button></section>' : '<p class="muted">Ты подключён как второй игрок. Управление лобби доступно создателю.</p>') + '</main>';
  const copyInvite = document.querySelector<HTMLButtonElement>("#copyInvite"); if (copyInvite) copyInvite.onclick = () => copyText(invite); document.querySelector<HTMLButtonElement>("#copyObs")!.onclick = () => copyText(obs);
  document.querySelectorAll<HTMLButtonElement>("[data-xo-cell]").forEach(button => button.onclick = () => void makeXOMove(Number(button.dataset.xoCell), isOwner, isGuest)); const reset = document.querySelector<HTMLButtonElement>("#resetXO"); if (reset) reset.onclick = () => void resetXO();
  document.querySelectorAll<HTMLButtonElement>("[data-fire]").forEach(button => button.onclick = () => void fireAt(Number(button.dataset.fire))); const resetBattle = document.querySelector<HTMLButtonElement>("#resetBattle"); if (resetBattle) resetBattle.onclick = () => void resetBattleship(); const del = document.querySelector<HTMLButtonElement>("#delete"); if (del) del.onclick = () => void deleteLobby(activeLobbyId);
}
function renderError(message: string): void { app.innerHTML = `<main class="wrap"><section class="panel"><h2>Не удалось открыть страницу</h2><p>${escapeHtml(message)}</p><a class="button" href="${location.pathname}">На главную</a></section></main>`; }
void start();
