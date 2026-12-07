import "./style.css";
import {
  ref, get, set, update, onValue,
  runTransaction, push, remove
} from "firebase/database";
import { db, ensureSignedIn } from "./firebase";

const MASTER_UID = "tInFWOAhW7akV3TCKcTUgxNv7yp2";
type XOState = { board: ("" | "X" | "O")[]; turn: "X" | "O"; winner: "" | "X" | "O" | "draw"; moves: number; updatedAt: number };
type Lobby = {
  owner: string;
  ownerName: string;
  name: string;
  createdAt: number;
  lastUsedAt: number;
  guestUid?: string;
  guestName?: string;
  selectedGame: "xo" | "battleship";
  accessMode?: "obs-only" | "two-player";
  status: "waiting" | "playing" | "finished";
  gameState?: XOState;
};
let uid = "";
let activeLobbyId = "";
let activeLobby: Lobby | null = null;
let stopLobbyListener: (() => void) | null = null;

const app = document.querySelector<HTMLDivElement>("#app")!;
const params = new URLSearchParams(location.search);
const inviteId = params.get("invite");
const obsId = params.get("obs");
const lobbyId = inviteId || obsId || params.get("lobby");

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]!));
}
function makeLink(query: string, id: string): string {
  return `${location.origin}${location.pathname}?${query}=${encodeURIComponent(id)}`;
}
function copyText(value: string): void {
  void navigator.clipboard.writeText(value).then(
    () => alert("Ссылка скопирована"),
    () => prompt("Скопируй ссылку:", value)
  );
}
function formatDate(value?: number): string {
  return value ? new Date(value).toLocaleString("ru-RU") : "Пока не использовалась";
}

async function start(): Promise<void> {
  app.innerHTML = `<main class="wrap"><section class="panel">Подключение к Firebase…</section></main>`;
  try {
    uid = await ensureSignedIn();
    if (obsId) {
      watchLobby(obsId, true);
    } else if (inviteId) {
      await joinLobby(inviteId);
    } else if (lobbyId) {
      watchLobby(lobbyId, false);
    } else {
      renderHome();
    }
  } catch (error) {
    renderError(error instanceof Error ? error.message : "Ошибка подключения");
  }
}

function renderHome(): void {
  app.innerHTML = `
    <main class="wrap">
      <header><h1>Pronsik Mini Games</h1><p>Лобби и мини-игры для стримов</p></header>
      <section class="panel">
        <h2>Создать лобби</h2>
        <label>Имя модератора<input id="ownerName" maxlength="32" placeholder="Например, Alex"></label>
        <label>Название комнаты<input id="lobbyName" maxlength="48" placeholder="Комната стрима"></label>
        <button id="create" class="primary">Создать лобби</button>
      </section>
      <section class="panel">
        <h2>Мои комнаты</h2><div id="myRooms">Загрузка…</div>
      </section>
      ${uid === MASTER_UID ? `<section class="panel"><h2>Панель владельца</h2><div id="allRooms">Загрузка комнат…</div></section>` : ""}
    </main>`;
  document.querySelector<HTMLButtonElement>("#create")!.onclick = () => {
    const ownerName = document.querySelector<HTMLInputElement>("#ownerName")!.value.trim();
    const name = document.querySelector<HTMLInputElement>("#lobbyName")!.value.trim();
    if (!ownerName || !name) return alert("Заполни имя модератора и название комнаты.");
    const modal = document.createElement("div");
    modal.className = "modal-backdrop";
    modal.innerHTML = "<section class='modal-card'><button class='modal-close' id='closeMode'>×</button><div class='section-kicker'>ШАГ 2 · ВЫБОР РЕЖИМА</div><h2>Во что играем?</h2><p class='muted'>Выбери игру и формат комнаты.</p><div class='game-options'><button type='button' class='game-option selected' data-game='xo'><span class='game-emoji'>✕ ○</span><strong>Крестики-нолики</strong><small>Для стрима и игры на двоих</small></button><button type='button' class='game-option' data-game='battleship'><span class='game-emoji'>⚓</span><strong>Морской бой</strong><small>Классическая игра на двоих</small></button></div><div id='xoModes' class='mode-options'><div class='section-kicker'>ФОРМАТ КОМНАТЫ</div><label class='mode-option'><input type='radio' name='xoMode' value='obs-only' checked><span><b>Одиночная — только OBS</b><small>Без приглашения второго игрока.</small></span></label><label class='mode-option'><input type='radio' name='xoMode' value='two-player'><span><b>На двоих</b><small>Создатель и один приглашённый игрок.</small></span></label></div><p id='battleNote' class='mode-note' hidden>Морской бой рассчитан на двух игроков.</p><button id='confirmMode' class='primary create-button'>Создать комнату →</button></section>";
    document.body.appendChild(modal);
    let game: Lobby["selectedGame"] = "xo";
    const modeBox = modal.querySelector<HTMLDivElement>("#xoModes")!;
    const note = modal.querySelector<HTMLParagraphElement>("#battleNote")!;
    modal.querySelectorAll<HTMLButtonElement>("[data-game]").forEach(button => button.onclick = () => {
      game = button.dataset.game as Lobby["selectedGame"];
      modal.querySelectorAll("[data-game]").forEach(item => item.classList.toggle("selected", item === button));
      modeBox.hidden = game !== "xo";
      note.hidden = game !== "battleship";
    });
    modal.querySelector<HTMLButtonElement>("#closeMode")!.onclick = () => modal.remove();
    modal.querySelector<HTMLButtonElement>("#confirmMode")!.onclick = () => {
      const mode = game === "xo" ? (modal.querySelector<HTMLInputElement>("input[name='xoMode']:checked")?.value || "obs-only") : "two-player";
      modal.remove();
      void createLobby(game, mode as "obs-only" | "two-player").catch(error => alert("Не удалось создать лобби: " + (error instanceof Error ? error.message : String(error))));
    };
  };
  void loadMyRooms();
  if (uid === MASTER_UID) void loadAllRooms();
}

async function createLobby(selectedGame: Lobby["selectedGame"], accessMode: "obs-only" | "two-player"): Promise<void> {
  const ownerName = (document.querySelector<HTMLInputElement>("#ownerName")!.value || "").trim();
  const name = (document.querySelector<HTMLInputElement>("#lobbyName")!.value || "").trim();
  if (!ownerName || !name) return alert("Заполни имя модератора и название комнаты.");
  const newRef = push(ref(db, "lobbies"));
  const key = newRef.key;
  if (!key) throw new Error("Не удалось создать ID комнаты");
  const now = Date.now();
  const lobby: Lobby = {
    owner: uid, ownerName, name, createdAt: now, lastUsedAt: now,
    selectedGame, accessMode, status: "waiting",
    ...(selectedGame === "xo" ? { gameState: { board: Array(9).fill(""), turn: "X" as const, winner: "" as const, moves: 0, updatedAt: now } } : {})
  };
  // Пишем два пути отдельно: так Firebase покажет, какое именно правило
  // запрещает запись, вместо общей ошибки для multi-location update.
  try {
    await set(ref(db, `lobbies/${key}`), lobby);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("PERMISSION_DENIED")) {
      throw new Error("Firebase запретил запись в /lobbies. Опубликуй актуальные Rules из database.rules.json в Firebase Console → Realtime Database → Rules.");
    }
    throw error;
  }

  try {
    await set(ref(db, `userLobbies/${uid}/${key}`), true);
  } catch (error) {
    // Не оставляем комнату-сироту, если индекс пользователя недоступен.
    try { await remove(ref(db, `lobbies/${key}`)); } catch { /* правила могут запретить очистку */ }
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("PERMISSION_DENIED")) {
      throw new Error("Комната создана, но Firebase запретил запись в /userLobbies. Опубликуй актуальные Rules из database.rules.json в Firebase Console → Realtime Database → Rules.");
    }
    throw error;
  }
  location.href = `?lobby=${encodeURIComponent(key)}`;
}

async function loadMyRooms(): Promise<void> {
  const node = document.querySelector<HTMLDivElement>("#myRooms");
  if (!node) return;
  node.textContent = "Загрузка…";
  try {
    const indexSnap = await get(ref(db, `userLobbies/${uid}`));
    const ids = indexSnap.exists() ? Object.keys(indexSnap.val() as Record<string, boolean>) : [];
    const rooms = await Promise.all(ids.map(async id => {
      const snap = await get(ref(db, `lobbies/${id}`));
      return snap.exists() ? { id, room: snap.val() as Lobby } : null;
    }));
    const rows = rooms.filter((item): item is { id: string; room: Lobby } => !!item && item.room.owner === uid)
      .map(({ id, room }) => `<article class="room">
        <b>${escapeHtml(room.name)}</b><small>Игра: ${room.selectedGame === "xo" ? "Крестики-нолики" : "Морской бой"}</small>
        <small>Модератор: ${escapeHtml(room.ownerName)}</small>
        <small>Последнее использование: ${formatDate(room.lastUsedAt)}</small>
        <a class="button" href="?lobby=${encodeURIComponent(id)}">Открыть управление</a>
        <button data-copy-invite="${id}">Скопировать приглашение</button>
        <button data-copy-obs="${id}">Скопировать OBS</button>
      </article>`);
    node.innerHTML = rows.join("") || "<p>У тебя пока нет лобби.</p>";
    node.querySelectorAll<HTMLButtonElement>("[data-copy-invite]").forEach(b =>
      b.onclick = () => copyText(makeLink("invite", b.dataset.copyInvite!)));
    node.querySelectorAll<HTMLButtonElement>("[data-copy-obs]").forEach(b =>
      b.onclick = () => copyText(makeLink("obs", b.dataset.copyObs!)));
  } catch (error) {
    node.innerHTML = `<p class="error">Не удалось загрузить комнаты: ${escapeHtml(error instanceof Error ? error.message : String(error))}</p>`;
  }
}

async function loadAllRooms(): Promise<void> {
  const node = document.querySelector<HTMLDivElement>("#allRooms");
  if (!node) return;
  try {
  const snap = await get(ref(db, "lobbies"));
  const rows: string[] = [];
  snap.forEach(child => {
    const room = child.val() as Lobby;
    rows.push(`<article class="room">
      <b>${escapeHtml(room.name)}</b>
      <small>Создатель: ${escapeHtml(room.ownerName)} · UID: ${escapeHtml(room.owner)}</small>
      <small>Последнее использование: ${formatDate(room.lastUsedAt)}</small>
      <button data-delete-lobby="${child.key}">Удалить лобби</button>
    </article>`);
  });
  node.innerHTML = rows.join("") || "<p>Лобби пока не созданы.</p>";
  node.querySelectorAll<HTMLButtonElement>("[data-delete-lobby]").forEach(b =>
    b.onclick = () => void deleteLobby(b.dataset.deleteLobby!));
  } catch (error) {
    node.innerHTML = `<p class="error">Не удалось загрузить все комнаты: ${escapeHtml(error instanceof Error ? error.message : String(error))}</p>`;
  }
}

async function deleteLobby(id: string): Promise<void> {
  if (uid !== MASTER_UID && activeLobby?.owner !== uid) return;
  if (!confirm("Удалить это лобби и его данные?")) return;
  await update(ref(db), {
    [`lobbies/${id}`]: null,
    [`userLobbies/${activeLobby?.owner || uid}/${id}`]: null
  });
  if (!lobbyId) {
    await loadAllRooms();
    await loadMyRooms();
  }
}

async function joinLobby(id: string): Promise<void> {
  const lobbyRef = ref(db, `lobbies/${id}`);
  const snap = await get(lobbyRef);
  if (!snap.exists()) return renderError("Лобби не найдено.");
  const room = snap.val() as Lobby;
  if (room.accessMode === "obs-only") return renderError("Это одиночная комната: доступна только создателю и OBS.");
  if (room.owner === uid) {
    location.href = `?lobby=${encodeURIComponent(id)}`;
    return;
  }
  // Атомарно занимаем единственный слот гостя. Повторный вход разрешён тому же UID.
  const guestRef = ref(db, `lobbies/${id}/guestUid`);
  const claim = await runTransaction(guestRef, current => {
    if (current === null || current === uid) return uid;
    return;
  });
  if (!claim.committed) return renderError("Место второго игрока уже занято.");
  // Гость не меняет общие данные лобби: только занимает своё место.
  location.href = `?lobby=${encodeURIComponent(id)}`;
}

function watchLobby(id: string, readOnly: boolean): void {
  activeLobbyId = id;
  let markedOpen = false;
  if (stopLobbyListener) stopLobbyListener();
  stopLobbyListener = onValue(ref(db, `lobbies/${id}`), snap => {
    if (!snap.exists()) return renderError("Это лобби удалено или не существует.");
    activeLobby = snap.val() as Lobby;
    const isOwner = activeLobby.owner === uid;
    const isGuest = activeLobby.guestUid === uid;
    if (!readOnly && !isOwner && !isGuest) {
      renderError("У тебя нет доступа к управлению этой комнатой.");
      return;
    }
    if (!readOnly && isOwner && !markedOpen) {
      markedOpen = true;
      void update(ref(db, `lobbies/${id}`), { lastUsedAt: Date.now() });
    }
    renderLobby(activeLobby, isOwner, isGuest, readOnly);
  }, error => renderError(error.message));
}

function xoWinner(board: ("" | "X" | "O")[]): "" | "X" | "O" | "draw" {
  const lines = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  for (const [a,b,c] of lines) if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
  return board.every(Boolean) ? "draw" : "";
}
async function makeXOMove(index: number, isOwner: boolean, isGuest: boolean): Promise<void> {
  const room = activeLobby;
  if (!room || room.selectedGame !== "xo") return;
  const solo = room.accessMode === "obs-only";
  await runTransaction(ref(db, "lobbies/" + activeLobbyId + "/gameState"), (current: XOState | null) => {
    current = current || { board: Array(9).fill(""), turn: "X", winner: "", moves: 0, updatedAt: Date.now() };
    if (current.winner || current.board[index]) return;
    if (solo ? !isOwner : (current.turn === "X" ? !isOwner : !isGuest)) return;
    const board = [...current.board];
    board[index] = current.turn;
    const winner = xoWinner(board);
    return { board, turn: current.turn === "X" ? "O" : "X", winner, moves: current.moves + 1, updatedAt: Date.now() };
  });
}
async function resetXO(): Promise<void> {
  if (!activeLobby || activeLobby.selectedGame !== "xo") return;
  await set(ref(db, "lobbies/" + activeLobbyId + "/gameState"), {
    board: Array(9).fill(""), turn: "X", winner: "", moves: 0, updatedAt: Date.now()
  });
}
function xoBoardHtml(state: XOState, interactive: boolean): string {
  return '<div class="xo-board">' + state.board.map((cell, index) =>
    interactive
      ? '<button class="xo-cell" data-xo-cell="' + index + '"' + (cell || state.winner ? " disabled" : "") + '>' + (cell || "") + '</button>'
      : '<div class="xo-cell">' + (cell || "") + '</div>'
  ).join("") + '</div>';
}
function xoStatus(state: XOState): string {
  if (state.winner === "draw") return "Ничья";
  if (state.winner) return "Победа: " + (state.winner === "X" ? "❌ Крестики" : "⭕ Нолики");
  return "Сейчас ходят: " + (state.turn === "X" ? "❌ Крестики" : "⭕ Нолики");
}
function renderLobby(room: Lobby, isOwner: boolean, isGuest: boolean, readOnly: boolean): void {
  const invite = makeLink("invite", activeLobbyId);
  const obs = makeLink("obs", activeLobbyId);
  const gameState: XOState = room.gameState || { board: Array(9).fill(""), turn: "X", winner: "", moves: 0, updatedAt: 0 };
  if (readOnly) {
    document.body.classList.add("obs-page");
    if (room.selectedGame === "xo") {
      app.innerHTML = '<main class="overlay xo-overlay"><h2>' + escapeHtml(room.name) + '</h2><p class="overlay-game">КРЕСТИКИ-НОЛИКИ</p>' +
        xoBoardHtml(gameState, false) + '<p class="overlay-status">' + xoStatus(gameState) + '</p><small>Ходов: ' + gameState.moves + ' · OBS</small></main>';
    } else {
      app.innerHTML = '<main class="overlay"><h2>' + escapeHtml(room.name) + '</h2><p class="overlay-game">МОРСКОЙ БОЙ</p>' +
        '<div class="stats"><div><b>' + escapeHtml(room.ownerName || "Игрок 1") + '</b><strong>—</strong><small>Кораблей потоплено</small></div>' +
        '<div><b>' + escapeHtml(room.guestName || "Игрок 2") + '</b><strong>—</strong><small>Кораблей потоплено</small></div></div>' +
        '<p class="overlay-status">' + (room.status === "waiting" ? "Ожидание второго игрока" : "Матч: " + room.status) + '</p><small>OBS · обновляется при изменении комнаты</small></main>';
    }
    return;
  }
  document.body.classList.remove("obs-page");
  app.innerHTML = '<main class="wrap"><a href="' + location.pathname + '">← Все комнаты</a>' +
    '<header><h1>' + escapeHtml(room.name) + '</h1><p>Создатель: ' + escapeHtml(room.ownerName) + '</p></header>' +
    '<section class="panel"><h2>Ссылки комнаты</h2>' +
    (room.accessMode === "obs-only" ? '<p class="notice">Одиночная комната — приглашение второго игрока отключено.</p>' : '<p>Приглашение для второго игрока</p><code>' + escapeHtml(invite) + '</code><button id="copyInvite">Скопировать приглашение</button>') +
    '<p>OBS — только просмотр</p><code>' + escapeHtml(obs) + '</code><button id="copyObs">Скопировать OBS-ссылку</button></section>' +
    '<section class="panel"><h2>Игроки</h2><p>Создатель: ' + escapeHtml(room.ownerName) + '</p>' +
    (room.accessMode === "obs-only" ? '<p class="notice">Одиночный режим — модератор управляет обоими символами.</p>' : '<p>Второй игрок: ' + (room.guestUid ? escapeHtml(room.guestName || "Подключён") : "Ожидаем приглашённого") + '</p>') +
    '<p>Последняя активность: ' + formatDate(room.lastUsedAt) + '</p></section>' +
    '<section class="panel"><h2>' + (room.selectedGame === "xo" ? "Крестики-нолики" : "Морской бой") + '</h2>' +
    (room.selectedGame === "xo" ? '<p class="overlay-status">' + xoStatus(gameState) + '</p>' + xoBoardHtml(gameState, true) +
      '<p>Ходов: ' + gameState.moves + '</p>' + (isOwner ? '<button id="resetXO" class="primary">Начать заново</button>' : '') +
      (room.accessMode === "obs-only" ? '<p class="muted">В одиночном режиме модератор по очереди ставит X и O.</p>' : '') :
      '<p>Игровое поле «Морского боя» ещё не подключено.</p>') + '</section>' +
    (isOwner ? '<section class="panel"><button id="delete" class="danger">Удалить лобби</button></section>' : '<p class="muted">Ты подключён как второй игрок. Управление лобби доступно создателю.</p>') + '</main>';
  const copyInvite = document.querySelector<HTMLButtonElement>("#copyInvite");
  if (copyInvite) copyInvite.onclick = () => copyText(invite);
  document.querySelector<HTMLButtonElement>("#copyObs")!.onclick = () => copyText(obs);
  document.querySelectorAll<HTMLButtonElement>("[data-xo-cell]").forEach(button => {
    button.onclick = () => void makeXOMove(Number(button.dataset.xoCell), isOwner, isGuest);
  });
  const reset = document.querySelector<HTMLButtonElement>("#resetXO");
  if (reset) reset.onclick = () => void resetXO();
  const del = document.querySelector<HTMLButtonElement>("#delete");
  if (del) del.onclick = () => void deleteLobby(activeLobbyId);
}
function renderError(message: string): void {
  app.innerHTML = `<main class="wrap"><section class="panel"><h2>Не удалось открыть страницу</h2><p>${escapeHtml(message)}</p><a class="button" href="${location.pathname}">На главную</a></section></main>`;
}

void start();
