<script setup lang="ts">
import PageHeading from "@/components/PageHeading.vue";
import RecapBanner from "@/components/RecapBanner.vue";
import SpeedDial from "@/components/SpeedDial.vue";
import { computed, ref, watch } from "vue";
import { useLibraryStore } from "@/stores/library";
import { usePlayerStore } from "@/stores/player";
import { useUiStore } from "@/stores/ui";
import Icon from "@/components/Icon.vue";
import FriendAvatar from "@/components/FriendAvatar.vue";
import { useFriendsStore } from "@/stores/friends";
import { useBaladeurStore } from "@/stores/baladeur";
import TrackRow from "@/components/TrackRow.vue";
import Artwork from "@/components/Artwork.vue";
import { type SharedTrack, useShareStore } from "@/stores/share";
import { filterByGenre, topGenres } from "@/lib/genres";
import type { Track } from "@/lib/types";

const library = useLibraryStore();
const player = usePlayerStore();
const ui = useUiStore();
const friends = useFriendsStore();
const share = useShareStore();
const baladeur = useBaladeurStore();

// Les vrais ajouts récents, piste par piste : un album bucketé par sa piste la plus
// récente montrait tout un album ancien dès qu'un seul morceau y était ajouté ou retouché.
const recentTracks = computed(() => [...library.tracks].sort((a, b) => b.added_secs - a.added_secs).slice(0, 60));
const featured = computed(() => recentTracks.value[0] ?? null);

// Chips de filtres : genres présents dans les ajouts récents, dans l'ordre de fréquence.
// S'il n'y a qu'un seul genre (ou aucun), il n'y a rien à filtrer : pas de chips.
const genreFilter = ref<string | null>(null);
const genres = computed(() => topGenres(recentTracks.value));
const shown = computed(() => filterByGenre(recentTracks.value, genreFilter.value));
function setFilter(g: string | null) {
  genreFilter.value = g;
}
// Un genre qui disparaît des ajouts récents (bibliothèque qui défile) laisserait un
// filtre actif sans puce active et une liste vide : on retombe sur « Tous ».
watch(genres, (g) => {
  if (genreFilter.value && !g.includes(genreFilter.value)) genreFilter.value = null;
});

// Sons reçus ou envoyés : à portée de main, sans avoir à les chercher.
function sharedTracks(direction: SharedTrack["direction"]) {
  return share.shared
    .filter((s) => s.direction === direction)
    .map((s) => library.byId(s.id))
    .filter((t): t is NonNullable<typeof t> => !!t)
    .slice(0, 6);
}
const received = computed(() => sharedTracks("recu"));
const sent = computed(() => sharedTracks("envoye"));
function playFrom(tracks: Track[], id: string) {
  void player.playQueue(tracks.map((t) => t.id), id);
}

function play(index: number) {
  const ids = shown.value.map((t) => t.id);
  void player.playQueue(ids, ids[index]);
}

/** La carte « Dernier ajout » lit la liste des ajouts récents en partant du morceau
 *  qu'elle affiche — filtre actif ou non (sinon elle lançait un autre morceau). */
function playFeatured() {
  const ids = recentTracks.value.map((t) => t.id);
  const i = recentTracks.value.findIndex((t) => t.id === featured.value?.id);
  if (ids.length) void player.playQueue(ids, ids[Math.max(0, i)]);
}
</script>

<template>
  <div class="page">
    <PageHeading eyebrow="Bibliothèque" title="Ajouts récents" description="Les derniers morceaux de votre bibliothèque." />
    <section v-if="featured" class="featured" aria-label="Dernier ajout">
      <div class="featured-art"><Artwork :track="featured" eager /></div>
      <div class="featured-info">
        <p class="eyebrow">Dernier ajout</p>
        <h2>{{ featured.title }}</h2>
        <p class="featured-artist">{{ featured.artist }}<template v-if="featured.album && featured.album !== 'Album inconnu'"> · {{ featured.album }}</template></p>
        <button type="button" class="pill pill-accent" @click="playFeatured"><Icon name="play" :size="16" /> Écouter</button>
      </div>
    </section>
    <div v-else class="empty-library">
      <Icon name="songs" :size="26" />
      <div><strong>Votre bibliothèque est vide</strong><p>Ajoutez des morceaux pour les retrouver ici.</p></div>
      <button type="button" class="pill pill-ghost" @click="ui.go({ name: 'download' })">Télécharger</button>
    </div>
    <RecapBanner />
    <!-- Speed dial (téléphone) : raccourcis visuels vers albums et playlists. -->
    <SpeedDial v-if="ui.isMobile" />
    <!-- Accès rapides (téléphone, lot 0.13.0) : ce qui ne s'atteignait que par les Réglages. -->
    <div v-if="ui.isMobile" class="quick">
      <button type="button" class="quick-tile" @click="ui.go({ name: 'download' })">
        <Icon name="import" :size="22" />
        <strong>Télécharger</strong>
        <small>Un lien ou une recherche</small>
      </button>
      <button type="button" class="quick-tile" @click="baladeur.enabled = true">
        <Icon name="phone" :size="22" />
        <strong>Mode baladeur</strong>
        <small>Molette et petit écran</small>
      </button>
    </div>
    <div v-if="friends.listening.length" class="friends-strip">
      <button v-for="x in friends.listening.slice(0, 8)" :key="x.friend.code" type="button" class="friend-chip" @click="ui.go({ name: 'friends' })">
        <FriendAvatar :name="x.friend.name" :src="x.friend.avatar" :size="34" :live="x.status.playing" />
        <span>
          <strong>{{ x.friend.name }}</strong>
          <small>{{ x.status.playing ? "♪" : "En pause ·" }} {{ x.status.title }} · {{ x.status.artist }}</small>
        </span>
      </button>
    </div>
    <button v-else-if="ui.isMobile" type="button" class="friends-link" @click="ui.go({ name: 'friends' })">
      <Icon name="user" :size="18" />
      <span>
        <strong>Proches</strong>
        <small>{{
          friends.enabled ? (friends.incoming.length ? `${friends.incoming.length} demande(s) reçue(s)` : "Voir ce qu'écoutent vos proches") : "Ajoutez-vous avec vos codes d'ami"
        }}</small>
      </span>
      <span class="chev" aria-hidden="true">›</span>
    </button>
    <section v-if="received.length">
      <div class="head"><h2>Reçus récemment</h2><button type="button" class="more" @click="ui.go({ name: 'shared' })">Historique</button></div>
      <div class="list">
        <div v-for="(track, i) in received" :key="track.id" class="row">
          <TrackRow :track="track" :index="i" striped @play="playFrom(received, track.id)" />
        </div>
      </div>
    </section>
    <section v-if="sent.length">
      <div class="head"><h2>Envoyés récemment</h2><button type="button" class="more" @click="ui.go({ name: 'shared' })">Historique</button></div>
      <div class="list">
        <div v-for="(track, i) in sent" :key="track.id" class="row">
          <TrackRow :track="track" :index="i" striped @play="playFrom(sent, track.id)" />
        </div>
      </div>
    </section>

    <section>
      <div class="head">
        <h2>Morceaux</h2>
        <button type="button" class="more" @click="ui.go({ name: 'songs' })">Tout afficher</button>
      </div>
      <!-- Filtres rapides : on trie la liste sur place, sans changer d'écran. -->
      <div v-if="genres.length > 1" class="chips" role="group" aria-label="Filtrer par genre">
        <button type="button" class="chip" :class="{ on: !genreFilter }" :aria-pressed="!genreFilter" @click="setFilter(null)">Tous</button>
        <button
          v-for="g in genres"
          :key="g"
          type="button"
          class="chip"
          :class="{ on: genreFilter === g }"
          :aria-pressed="genreFilter === g"
          @click="setFilter(genreFilter === g ? null : g)"
        >
          {{ g }}
        </button>
      </div>
      <div class="list">
        <div v-for="(track, i) in shown" :key="track.id" class="row">
          <TrackRow :track="track" :index="i" striped @play="play(i)" />
        </div>
        <p v-if="genreFilter && !shown.length" class="no-chip muted">Aucun morceau pour ce filtre.</p>
      </div>
    </section>
  </div>
</template>

<style scoped>
.recent-heading { margin-bottom: 26px; }
.eyebrow {
  margin: 0 0 8px;
  color: var(--accent);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
.recent-heading .page-title { margin: 0 0 6px; }
.recent-heading .page-title::after { display: none; }
.intro, .featured-artist, .empty-library p { margin: 0; color: var(--text-2); }
.featured, .empty-library {
  display: flex;
  align-items: center;
  gap: clamp(18px, 3vw, 36px);
  padding: clamp(18px, 2.5vw, 32px);
  border: 1px solid var(--separator);
  border-radius: var(--radius-lg);
  background: var(--bg-elevated);
}
.featured {
  position: relative;
  overflow: hidden;
  justify-content: space-between;
  margin-bottom: 28px;
  background: linear-gradient(110deg, var(--bg-elevated) 42%, color-mix(in srgb, var(--accent) 13%, var(--bg-elevated)));
}
.featured::before {
  content: "";
  position: absolute;
  right: 0;
  top: 0;
  width: 5px;
  height: 100%;
  background: var(--accent);
  clip-path: polygon(65% 0, 100% 0, 100% 100%, 0 100%);
}
.featured-art { width: clamp(120px, 17vw, 220px); flex: none; }
.featured-info { min-width: 0; }
@media (min-width: 601px) {
  .featured-info { order: -1; }
}
.featured-info h2 {
  margin: 0 0 6px;
  font-size: clamp(23px, 2.6vw, 36px);
  line-height: 1.12;
  letter-spacing: -0.035em;
  overflow-wrap: anywhere;
}
.featured-info .pill { margin-top: 18px; }
.empty-library { margin-bottom: 28px; gap: 14px; flex-wrap: wrap; }
.empty-library > svg { color: var(--accent); }
.empty-library .pill { margin-left: auto; }
@media (max-width: 600px) {
  .recent-heading { margin-bottom: 18px; }
  .featured { align-items: flex-start; justify-content: flex-start; gap: 14px; padding: 14px; }
  .featured::before { display: none; }
  .featured-art { width: clamp(88px, 28vw, 130px); }
  .featured-info .pill { margin-top: 10px; }
  .featured-info .eyebrow { margin-bottom: 4px; }
}
section {
  margin-bottom: 34px;
}
.head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  margin-bottom: 12px;
}
h2 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 19px;
  font-weight: 700;
}
.more {
  border: 0;
  background: none;
  color: var(--accent);
  font-size: 13px;
}
.row {
  height: 52px;
}
/* Chips de filtres : rangée défilante, jamais de retour à la ligne (une seconde ligne
   volerait de la hauteur aux morceaux). */
.chips {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
  overflow-x: auto;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
}
.chips::-webkit-scrollbar {
  display: none;
}
.chip {
  flex: none;
  height: 30px;
  padding: 0 13px;
  border: 1px solid var(--separator);
  border-radius: var(--radius-pill);
  background: rgba(var(--fg-rgb), 0.05);
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
  transition: background-color 150ms var(--ease), color 150ms var(--ease), transform 150ms var(--ease);
}
.chip:hover {
  color: var(--text);
}
.chip:active {
  transform: scale(0.96);
}
.chip.on {
  border-color: transparent;
  background: var(--accent);
  color: var(--on-accent, #fff);
}
.chip:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .chip {
    transition: none;
  }
}
.no-chip {
  margin: 6px 2px;
  font-size: 13px;
}
.friends-strip {
  display: flex;
  gap: 10px;
  margin: 0 0 14px;
  overflow-x: auto;
  scrollbar-width: none;
}
.friend-chip {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: 280px;
  padding: 8px 14px 8px 8px;
  border: 0;
  border-radius: var(--radius-pill);
  background: rgba(var(--fg-rgb), 0.06);
  color: var(--text);
  text-align: left;
}
.friend-chip span {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.friend-chip strong {
  font-size: 13px;
}
.friend-chip small {
  font-size: 11.5px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.friends-link {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  width: 100%;
  margin: 0 0 24px;
  padding: 12px 14px;
  border: 1px solid var(--separator);
  border-radius: var(--radius);
  background: rgba(var(--fg-rgb), 0.045);
  color: var(--text);
  text-align: left;
}
.friends-link > :first-child { color: var(--accent); }
.friends-link span:not(.chev) {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.friends-link strong { font-size: 14px; }
.friends-link small { font-size: 12px; line-height: 1.4; color: var(--text-2); }
.friends-link .chev { font-size: 20px; color: var(--text-2); }
.quick {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-2);
  margin-bottom: var(--space-3);
}
.quick-tile {
  display: grid;
  justify-items: start;
  gap: 3px;
  padding: 14px;
  border: 0;
  border-radius: var(--radius);
  background: linear-gradient(140deg, color-mix(in srgb, var(--accent) 22%, transparent), rgba(var(--fg-rgb), 0.04));
  color: var(--text);
  font: inherit;
  text-align: left;
  transition: transform 0.15s ease;
}
.quick-tile > :first-child {
  margin-bottom: 4px;
  color: var(--accent);
}
.quick-tile strong {
  font-size: 14px;
}
.quick-tile small {
  color: var(--text-3);
  font-size: 12px;
}
.quick-tile:active {
  transform: scale(0.97);
}
@media (prefers-reduced-motion: reduce) {
  .quick-tile {
    transition: none;
  }
}
</style>
