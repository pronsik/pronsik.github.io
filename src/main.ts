import "./style.css";
import {
  ref, get, set, update, onValue,
  runTransaction, push, remove
} from "firebase/database";
import { db, ensureSignedIn } from "./firebase";

const MASTER_UID = "tInFWOAhW7akV3TCKcTUgxNv7yp2";
type Lobby = {
  owner: string;
  ownerName: string;
  name: string;
  createdAt: number;
  lastUsedAt: number;
  guestUid?: string;
  guestName?: string;
  selectedGame: "xo" | "battleship";
  status: "waiting" | "playing" | "finished";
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
        <label>Игра
          <select id="selectedGame">
            <option value="xo">Крестики-нолики (XO)</option>
            <option value="battleship">Морской бой</option>
          </select>
        </label>
        <button id="create" class="primary">Создать лобби</button>
      </section>
      <section class="panel">
        <h2>Мои комнаты</h2><div id="myRooms">Загрузка…</div>
      </section>
      ${uid === MASTER_UID ? `<section class="panel"><h2>Панель владельца</h2><div id="allRooms">Загрузка комнат…</div></section>` : ""}
    </main>`;
  document.querySelector<HTMLButtonElement>("#create")!.onclick = () => {
    void createLobby().catch(error => {
      alert("Не удалось создать лобби: " + (error instanceof Error ? error.message : String(error)));
    });
  };
  void loadMyRooms();
  if (uid === MASTER_UID) void loadAllRooms();
}

async function createLobby(): Promise<void> {
  const ownerName = (document.querySelector<HTMLInputElement>("#ownerName")!.value || "").trim();
  const name = (document.querySelector<HTMLInputElement>("#lobbyName")!.value || "").trim();
  if (!ownerName || !name) return alert("Заполни имя модератора и название комнаты.");
  const selectedGame = document.querySelector<HTMLSelectElement>("#selectedGame")!.value as Lobby["selectedGame"];
  const newRef = push(ref(db, "lobbies"));
  const key = newRef.key;
  if (!key) throw new Error("Не удалось создать ID комнаты");
  const now = Date.now();
  const lobby: Lobby = {
    owner: uid, ownerName, name, createdAt: now, lastUsedAt: now,
    selectedGame, status: "waiting"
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

function renderLobby(room: Lobby, isOwner: boolean, isGuest: boolean, readOnly: boolean): void {
  const invite = makeLink("invite", activeLobbyId);
  const obs = makeLink("obs", activeLobbyId);
  if (readOnly) {
    app.innerHTML = `<main class="overlay">
      <h2>${escapeHtml(room.name)}</h2><p>МОРСКОЙ БОЙ</p>
      <div class="stats"><div><b>${room.ownerName ? escapeHtml(room.ownerName) : "Игрок 1"}</b><strong>—</strong><small>Кораблей потоплено</small></div>
      <div><b>${room.guestName ? escapeHtml(room.guestName) : "Игрок 2"}</b><strong>—</strong><small>Кораблей потоплено</small></div></div>
      <p>${room.status === "waiting" ? "Ожидание второго игрока" : "Матч: " + room.status}</p>
      <small>OBS · обновляется при изменении комнаты</small>
    </main>`;
    return;
  }
  app.innerHTML = `<main class="wrap">
    <a href="${location.pathname}">← Все комнаты</a>
    <header><h1>${escapeHtml(room.name)}</h1><p>Создатель: ${escapeHtml(room.ownerName)}</p></header>
    <section class="panel">
      <h2>Ссылки комнаты</h2>
      <p>Приглашение для второго игрока</p><code>${escapeHtml(invite)}</code>
      <button id="copyInvite">Скопировать приглашение</button>
      <p>OBS — только просмотр</p><code>${escapeHtml(obs)}</code>
      <button id="copyObs">Скопировать OBS-ссылку</button>
    </section>
    <section class="panel">
      <h2>Игроки</h2>
      <p>Создатель: ${escapeHtml(room.ownerName)}</p>
      <p>Второй игрок: ${room.guestUid ? escapeHtml(room.guestName || "Подключён") : "Ожидаем приглашённого"}</p>
      <p>Последняя активность: ${formatDate(room.lastUsedAt)}</p>
    </section>
    <section class="panel">
      <h2>Мини-игра</h2>
      <p>Выбрана игра: ${room.selectedGame === "battleship" ? "Морской бой" : "Крестики-нолики"}</p>
      <p>Сейчас подключена основа лобби и одноразового приглашения. Игровая логика и приватные поля флота будут добавлены следующим этапом.</p>
    </section>
    ${isOwner ? `<section class="panel"><button id="delete" class="danger">Удалить лобби</button></section>` : `<p class="muted">Ты подключён как второй игрок. Управление лобби доступно создателю.</p>`}
  </main>`;
  document.querySelector<HTMLButtonElement>("#copyInvite")!.onclick = () => copyText(invite);
  document.querySelector<HTMLButtonElement>("#copyObs")!.onclick = () => copyText(obs);
  const del = document.querySelector<HTMLButtonElement>("#delete");
  if (del) del.onclick = () => void deleteLobby(activeLobbyId);
  void isGuest;
}

function renderError(message: string): void {
  app.innerHTML = `<main class="wrap"><section class="panel"><h2>Не удалось открыть страницу</h2><p>${escapeHtml(message)}</p><a class="button" href="${location.pathname}">На главную</a></section></main>`;
}

void start();
