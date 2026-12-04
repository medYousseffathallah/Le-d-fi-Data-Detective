<svelte:head>
  <meta
    name="description"
    content="Un musée statique consacré aux réussites de l’humanité, de 2006 à 2046."
  />
</svelte:head>

<script lang="ts">
  import { rooms } from '../museum/rooms';
</script>

<header class="site-header">
  <a class="wordmark" href="/" aria-label="Musée des Réussites, accueil">
    <span class="wordmark-mark" aria-hidden="true">MR</span>
    <span>Musée des Réussites</span>
  </a>
  <nav aria-label="Navigation principale">
    <a href="#explorer">Explorer</a>
    <a href="#souvenirs">Mur des souvenirs</a>
    <a href="#apropos">À propos</a>
  </nav>
</header>

<main id="contenu">
  <section class="hero" aria-labelledby="hero-title">
    <p class="eyebrow">2006 — 2046 · Un musée du futur proche</p>
    <h1 id="hero-title">Les réussites<br />que nous avons <em>en commun.</em></h1>
    <p class="hero-copy">
      Un parcours à travers les idées, les découvertes et les gestes qui ont rendu
      le monde meilleur.
    </p>
    <a class="primary-link" href="#explorer">Entrer dans le musée <span aria-hidden="true">↗</span></a>
    <div class="hero-note" aria-label="Le musée reste accessible sans connexion">
      <span class="status-dot" aria-hidden="true"></span>
      <span>Le musée est ouvert, même hors ligne.</span>
    </div>
    <div class="hero-art" aria-hidden="true">
      <div class="orbit orbit-one"></div>
      <div class="orbit orbit-two"></div>
      <div class="orbit orbit-three"></div>
      <div class="sun"></div>
      <span class="art-label label-top">une idée</span>
      <span class="art-label label-bottom">devient demain</span>
    </div>
  </section>

  <section class="intro section-wrap" id="explorer" aria-labelledby="explorer-title">
    <div class="section-kicker"><span>01</span> Le parcours</div>
    <div>
      <h2 id="explorer-title">Cinq portes vers<br />un avenir partagé.</h2>
      <p class="section-copy">
        De l’énergie aux océans, chaque salle raconte une avancée collective.
        Les récits du musée arrivent dans la prochaine étape du projet.
      </p>
    </div>
    <div class="room-grid" aria-label="Thèmes des salles du musée">
      {#each rooms as room, index (room.id)}
        <article class="room-card room-{room.id}">
          <span>{String(index + 1).padStart(2, '0')} / {room.title}</span>
          <strong>{room.summary}</strong>
          <span class="room-arrow" aria-hidden="true">↗</span>
        </article>
      {/each}
    </div>
  </section>

  <section class="wall section-wrap" id="souvenirs" aria-labelledby="wall-title">
    <div class="section-kicker"><span>02</span> Le mur des souvenirs</div>
    <div class="wall-copy">
      <h2 id="wall-title">Une réussite vous a marqué·e ?</h2>
      <p>Le mur collaboratif permettra bientôt de partager un souvenir avec les autres visiteurs. Vos messages resteront sur votre appareil et circuleront directement entre visiteurs connectés.</p>
      <p class="small-note">Aucun compte requis. La disponibilité des échanges dépend des connexions entre visiteurs.</p>
    </div>
    <div class="wall-placeholder" role="status">
      <span class="wall-icon" aria-hidden="true">✳</span>
      <span>Le mur se prépare</span>
      <span class="wall-caption">Le musée reste visitable sans lui.</span>
    </div>
  </section>
</main>

<footer id="apropos">
  <a class="wordmark footer-mark" href="/">
    <span class="wordmark-mark" aria-hidden="true">MR</span>
    <span>Musée des Réussites</span>
  </a>
  <p>Un musée statique, pensé pour être partagé.</p>
  <span>France · 2026</span>
</footer>
