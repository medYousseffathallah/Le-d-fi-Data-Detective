<script lang="ts">
  import Home from './routes/Home.svelte';

  // The diagnostic screen is dev-only: in production builds the import is
  // dead code, so the test UI is not shipped.
  const diagnosticRequested = new globalThis.URLSearchParams(globalThis.location.search).has('p2p-test');
  const diagnostic = import.meta.env.DEV && diagnosticRequested
    ? import('./routes/P2PTest.svelte')
    : null;
</script>

<svelte:head>
  <title>Musée des Réussites</title>
</svelte:head>

<a class="skip-link" href="#contenu">Aller au contenu</a>
{#if diagnostic}
  {#await diagnostic then module}
    {@const Diagnostic = module.default}
    <Diagnostic />
  {:catch}
    <main id="contenu"><p>Outil de diagnostic indisponible.</p></main>
  {/await}
{:else}
  <Home />
{/if}
