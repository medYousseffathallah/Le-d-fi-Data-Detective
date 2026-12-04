<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { RoomSnapshot, Wall, WallView } from '../p2p';

  const MAX_MESSAGE_LENGTH = 280;

  let roomId = 'ndi-p2p-test-room';
  let draft = '';
  let memoryDraft = '';
  let wall: Wall | undefined;
  let view: WallView | undefined;
  let snapshot: RoomSnapshot | undefined;
  let unsubscribeWall: (() => void) | undefined;
  let joining = false;
  let errorMessage = '';

  async function joinRoom(event: { preventDefault: () => void }): Promise<void> {
    event.preventDefault();
    if (wall || joining) return;

    joining = true;
    errorMessage = '';
    try {
      const { loadOrCreateIdentity, openWall } = await import('../p2p');
      const identity = await loadOrCreateIdentity();
      const nextWall = await openWall(roomId.trim(), { identity });
      wall = nextWall;
      unsubscribeWall = nextWall.subscribe((nextView) => {
        view = nextView;
        snapshot = nextView.connection;
      });
      const persisted = await nextWall.ready;
      if (!persisted) {
        errorMessage = 'Stockage IndexedDB indisponible : les données restent en mémoire.';
      }
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : 'Impossible de rejoindre cette salle.';
      await leaveRoom();
    } finally {
      joining = false;
    }
  }

  async function leaveRoom(): Promise<void> {
    const previous = wall;
    if (!previous) return;

    unsubscribeWall?.();
    unsubscribeWall = undefined;
    wall = undefined;
    view = undefined;
    snapshot = undefined;
    await previous.close();
  }

  async function sendTestMessage(event: { preventDefault: () => void }): Promise<void> {
    event.preventDefault();
    const text = draft.trim();
    if (!wall || !text) return;
    try {
      await wall.sendChat(text);
      draft = '';
      errorMessage = '';
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : 'Message refusé.';
    }
  }

  async function addMemory(event: { preventDefault: () => void }): Promise<void> {
    event.preventDefault();
    const text = memoryDraft.trim();
    if (!wall || !text) return;
    try {
      await wall.addMemory(text);
      memoryDraft = '';
      errorMessage = '';
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : 'Souvenir refusé.';
    }
  }

  async function restore(id: string): Promise<void> {
    if (!wall) return;
    try {
      await wall.restoreMemory(id);
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : 'Restauration impossible.';
    }
  }

  function statusLabel(state: RoomSnapshot['state'] | undefined): string {
    switch (state) {
      case 'connecting': return 'Chargement du stockage local';
      case 'searching': return 'Recherche de pairs';
      case 'no-peers': return 'Aucun pair trouvé pour le moment';
      case 'connected': return 'Connecté';
      case 'offline': return 'Hors ligne';
      case 'closed': return 'Salle fermée';
      default: return 'Pas encore connecté';
    }
  }

  function visitorLabel(authorKey: string): string {
    return authorKey.slice(authorKey.indexOf(':') + 1, authorKey.indexOf(':') + 7);
  }

  function formatTime(timestamp: number): string {
    return new Intl.DateTimeFormat('fr-FR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(timestamp);
  }

  onDestroy(() => {
    unsubscribeWall?.();
    void wall?.close();
  });
</script>

<svelte:head>
  <title>Test P2P — Musée des Réussites</title>
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main class="test-page" id="contenu">
  <header class="topbar">
    <a class="back-link" href="/">← Retour au musée</a>
    <span class="eyebrow">Outil de test · réseau pair à pair</span>
  </header>

  <section class="intro" aria-labelledby="page-title">
    <p class="eyebrow">Salle de diagnostic</p>
    <h1 id="page-title">Tester la connexion<br />entre visiteurs.</h1>
    <p class="lede">
      Ouvrez cette page dans deux navigateurs, rejoignez le même identifiant de
      salle et envoyez un message de test.
    </p>
  </section>

  <section class="test-card" aria-label="Outil de test du réseau P2P">
    <form class="join-form" onsubmit={joinRoom}>
      <label for="room-id">Identifiant de la salle</label>
      <div class="join-row">
        <input
          id="room-id"
          bind:value={roomId}
          autocomplete="off"
          maxlength="64"
          pattern="[A-Za-z0-9_-]+"
          required
          disabled={joining || Boolean(wall)}
        />
        {#if wall}
          <button class="secondary-button" type="button" onclick={leaveRoom}>Quitter</button>
        {:else}
          <button class="primary-button" type="submit" disabled={joining || !roomId.trim()}>
            {joining ? 'Connexion…' : 'Rejoindre'}
          </button>
        {/if}
      </div>
    </form>

    <div class="connection-status" aria-live="polite">
      <span class="status-dot" class:is-connected={snapshot?.state === 'connected'} aria-hidden="true"></span>
      <strong data-testid="connection-state">{statusLabel(snapshot?.state)}</strong>
      <span class="peer-count" data-testid="peer-count">
        {snapshot?.peerIds.length ?? 0} pair{(snapshot?.peerIds.length ?? 0) === 1 ? '' : 's'}
      </span>
    </div>

    {#if snapshot?.error || errorMessage}
      <p class="error-message" role="alert">{errorMessage || snapshot?.error}</p>
    {/if}

    <div class="privacy-note" role="note">
      <strong>Données de test uniquement.</strong>
      <span>Chaque message est signé avec une clé qui reste sur cet appareil. Le réseau ne garantit ni la livraison ni la conservation. N’y saisissez aucune donnée personnelle.</span>
    </div>

    <form class="message-form" onsubmit={sendTestMessage}>
      <label for="test-message">Message de test</label>
      <div class="message-row">
        <input
          id="test-message"
          bind:value={draft}
          maxlength={MAX_MESSAGE_LENGTH}
          placeholder="Ex. Bonjour depuis le navigateur A"
          disabled={!wall}
        />
        <button class="primary-button" type="submit" disabled={!wall || !draft.trim()}>
          Envoyer le message
        </button>
      </div>
      <span class="input-hint">{draft.length}/{MAX_MESSAGE_LENGTH} caractères</span>
    </form>

    <section class="message-section" aria-labelledby="messages-title">
      <div class="message-heading">
        <div>
          <p class="eyebrow">État partagé</p>
          <h2 id="messages-title">Messages de la salle</h2>
        </div>
        <span class="message-count">{view?.chat.length ?? 0} vérifié{(view?.chat.length ?? 0) === 1 ? '' : 's'}</span>
      </div>
      {#if view && view.chat.length}
        <ol class="message-list" role="log" aria-label="Messages de test partagés" data-testid="test-message-list">
          {#each view.chat as message (message.id)}
            <li class="message-item">
              <span class="message-avatar" aria-hidden="true">{message.authorKey.slice(message.authorKey.indexOf(':') + 1, message.authorKey.indexOf(':') + 2).toUpperCase()}</span>
              <div class="message-body">
                <div class="message-meta">
                  <strong>Visiteur {visitorLabel(message.authorKey)}</strong>
                  <time datetime={new Date(message.createdAt).toISOString()}>{formatTime(message.createdAt)}</time>
                </div>
                <p>{message.text}</p>
              </div>
            </li>
          {/each}
        </ol>
      {:else}
        <p class="empty-state" data-testid="test-message-list">Aucun message pour le moment. Rejoignez la salle puis envoyez un message de test.</p>
      {/if}
    </section>

    <section class="message-section" aria-labelledby="wall-title">
      <div class="message-heading">
        <div>
          <p class="eyebrow">Mur des souvenirs</p>
          <h2 id="wall-title">Souvenirs vérifiés</h2>
        </div>
        <span class="message-count">{view?.rejectedRecords ?? 0} rejeté{(view?.rejectedRecords ?? 0) === 1 ? '' : 's'}</span>
      </div>
      <form class="message-form" onsubmit={addMemory}>
        <label for="memory-text">Souvenir</label>
        <div class="message-row">
          <input id="memory-text" bind:value={memoryDraft} maxlength={MAX_MESSAGE_LENGTH} disabled={!wall} />
          <button class="primary-button" type="submit" disabled={!wall || !memoryDraft.trim()}>Ajouter le souvenir</button>
        </div>
      </form>
      {#if view && view.memories.length}
        <ol class="message-list" aria-label="Souvenirs vérifiés" data-testid="memory-list">
          {#each view.memories as memory (memory.id)}
            <li class="message-item" class:is-faded={memory.faded}>
              <div class="message-body">
                <div class="message-meta">
                  <strong>Visiteur {visitorLabel(memory.authorKey)}{memory.faded ? ' · estompé' : ''}</strong>
                  <time datetime={new Date(memory.createdAt).toISOString()}>{formatTime(memory.createdAt)}</time>
                </div>
                <p>{memory.text}</p>
                {#if memory.faded}
                  <button class="secondary-button" type="button" onclick={() => restore(memory.id)}>Restaurer</button>
                {/if}
              </div>
            </li>
          {/each}
        </ol>
      {:else}
        <p class="empty-state">Aucun souvenir vérifié pour le moment.</p>
      {/if}
    </section>
  </section>

  <footer class="page-footer">
    <span>Signalisation Nostr · échanges chiffrés via WebRTC</span>
    <span data-testid="persistence-state">{view?.connection.persistence === 'indexeddb' ? 'Stockage local prêt' : view?.connection.persistence === 'memory' ? 'Stockage en mémoire' : 'Stockage local en attente'}</span>
  </footer>
</main>

<style>
  :global(body) { background: #f1efe9; color: #222720; }
  .test-page { --muted: #676c63; --line: #deded5; --green: #375d49; width: min(100% - 40px, 980px); margin: 0 auto; padding: 30px 0 42px; }
  .topbar, .page-footer { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
  .back-link { color: #355a47; font-size: .82rem; font-weight: 700; text-decoration: none; }
  .back-link:hover { text-decoration: underline; text-underline-offset: 4px; }
  .eyebrow { margin: 0 0 10px; color: #55725f; font: 600 .67rem 'Courier New', monospace; letter-spacing: .1em; text-transform: uppercase; }
  .topbar > .eyebrow { margin: 0; }
  .intro { max-width: 690px; padding: 74px 0 34px; }
  h1, h2 { font-family: Georgia, 'Times New Roman', serif; font-weight: 500; letter-spacing: -.045em; }
  h1 { margin: 0 0 18px; font-size: clamp(2.8rem, 7vw, 5rem); line-height: .99; }
  .lede { max-width: 540px; color: var(--muted); font-size: 1rem; line-height: 1.7; }
  .test-card { padding: clamp(22px, 5vw, 42px); border: 1px solid var(--line); border-radius: 14px; background: #fffefa; box-shadow: 0 14px 50px #2a35200c; }
  label { display: block; margin-bottom: 9px; font-size: .77rem; font-weight: 700; }
  .join-row, .message-row { display: flex; gap: 10px; }
  input { min-width: 0; width: 100%; height: 46px; padding: 0 13px; border: 1px solid #cdd0c6; border-radius: 6px; background: white; color: #222720; font: inherit; font-size: .86rem; }
  input:focus-visible, button:focus-visible, a:focus-visible { outline: 3px solid #bd6a38; outline-offset: 3px; }
  input:disabled { background: #f3f3ef; color: #62665f; }
  button { min-height: 44px; padding: 0 18px; border: 0; border-radius: 6px; font: inherit; font-size: .79rem; font-weight: 700; cursor: pointer; white-space: nowrap; }
  button:disabled { cursor: not-allowed; opacity: .5; }
  .primary-button { background: #304a39; color: white; }
  .primary-button:hover:not(:disabled) { background: #22372a; }
  .secondary-button { border: 1px solid #a9b1a5; background: transparent; color: #304a39; }
  .connection-status { display: flex; align-items: center; gap: 10px; margin: 20px 0 18px; padding: 13px 15px; border-radius: 7px; background: #f0f2ed; font-size: .79rem; }
  .status-dot { width: 9px; height: 9px; border-radius: 50%; background: #b78442; }
  .status-dot.is-connected { background: #4d8c58; box-shadow: 0 0 0 4px #4d8c581b; }
  .peer-count { margin-left: auto; color: var(--muted); }
  .error-message { margin: -5px 0 18px; color: #a1372d; font-size: .79rem; }
  .privacy-note { display: grid; gap: 4px; margin-bottom: 30px; padding: 13px 15px; border-left: 3px solid #bc8550; background: #faf3e8; color: #584a37; font-size: .76rem; line-height: 1.55; }
  .message-form { padding-top: 22px; border-top: 1px solid var(--line); }
  .input-hint { display: block; margin-top: 7px; color: var(--muted); text-align: right; font: .65rem 'Courier New', monospace; }
  .message-section { margin-top: 40px; }
  .message-heading { display: flex; justify-content: space-between; align-items: end; gap: 20px; margin-bottom: 14px; }
  .message-heading .eyebrow { margin-bottom: 6px; }
  h2 { margin: 0; font-size: clamp(1.65rem, 4vw, 2.35rem); }
  .message-count { color: var(--muted); font-size: .7rem; }
  .message-list { display: grid; gap: 0; margin: 0; padding: 0; list-style: none; }
  .message-item { display: flex; gap: 12px; padding: 16px 2px; border-top: 1px solid var(--line); }
  .message-item.is-faded { opacity: .6; }
  .message-avatar { display: grid; flex: 0 0 34px; place-items: center; width: 34px; height: 34px; border-radius: 50%; background: #dce5d9; color: #385640; font: 600 .78rem Georgia, serif; }
  .message-body { flex: 1; min-width: 0; }
  .message-meta { display: flex; justify-content: space-between; gap: 12px; font-size: .71rem; }
  .message-meta time { color: var(--muted); font: .65rem 'Courier New', monospace; }
  .message-body p { margin: 7px 0 0; color: #43483f; font-size: .85rem; line-height: 1.55; overflow-wrap: anywhere; }
  .empty-state { margin: 0; padding: 24px 0 6px; border-top: 1px solid var(--line); color: var(--muted); font-size: .82rem; line-height: 1.6; }
  .page-footer { margin-top: 22px; color: var(--muted); font: .63rem 'Courier New', monospace; }
  @media (max-width: 600px) {
    .test-page { width: min(100% - 28px, 980px); padding-top: 20px; }
    .topbar { align-items: flex-start; flex-direction: column-reverse; gap: 12px; }
    .intro { padding-top: 55px; }
    .join-row, .message-row { align-items: stretch; flex-direction: column; }
    button { width: 100%; }
    .page-footer { align-items: flex-start; flex-direction: column; }
  }
  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { scroll-behavior: auto !important; transition-duration: .01ms !important; animation-duration: .01ms !important; } }
</style>
