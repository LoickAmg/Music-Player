<script setup lang="ts">
import { useActivityStore } from "@/stores/activity";
import { useAppearanceStore } from "@/stores/appearance";
import { useUiStore } from "@/stores/ui";
import Icon from "./Icon.vue";

// Téléphone : retour, recherche, bascule clair / sombre et réglages (photo de profil si
// choisie) en haut de l'écran.
const ui = useUiStore();
const appearance = useAppearanceStore();
const activity = useActivityStore();
</script>

<template>
  <header class="mobile-top">
    <button v-if="ui.canGoBack && !['recent', 'albums', 'artists', 'songs', 'playlists', 'friends'].includes(ui.route.name)" type="button" class="top-btn" aria-label="Retour" @click="ui.back()">
      <Icon name="back" :size="22" />
    </button>
    <label class="search fieldbox">
      <Icon name="search" :size="16" />
      <input
        :value="ui.search"
        type="search"
        placeholder="Rechercher"
        aria-label="Rechercher dans la bibliothèque"
        enterkeyhint="search"
        @input="ui.setSearch(($event.target as HTMLInputElement).value)"
        @click="ui.reopenSearch()"
        @keydown.enter="ui.reopenSearch()"
      />
    </label>
    <button v-if="activity.hasHistory" type="button" class="top-btn activity" :class="{ on: ui.route.name === 'activity', busy: activity.count > 0 }" :aria-label="activity.count ? `Activité : ${activity.count} en cours` : 'Activité'" @click="ui.go({ name: 'activity' })">
      <Icon name="activity" :size="21" />
      <span v-if="activity.count" class="count" aria-hidden="true">{{ activity.count }}</span>
    </button>
    <button type="button" class="top-btn" :aria-label="appearance.light ? 'Passer en mode sombre' : 'Passer en mode clair'" @click="appearance.toggleScheme()">
      <Icon :name="appearance.light ? 'moon' : 'sun'" :size="20" />
    </button>
    <button type="button" class="top-btn" :class="{ on: ui.route.name === 'settings' }" aria-label="Réglages" @click="ui.go({ name: 'settings' })">
      <Icon name="settings" :size="21" />
    </button>
    <button type="button" class="top-btn top-me" :class="{ on: ui.route.name === 'profile' }" aria-label="Mon profil" @click="ui.go({ name: 'profile' })">
      <img v-if="appearance.settings.profile.avatar" class="me" :src="appearance.assetUrl(appearance.settings.profile.avatar)" alt="" />
      <Icon v-else name="user" :size="21" />
    </button>
  </header>
</template>

<style scoped>
.activity {
  position: relative;
}
/* Tâche en cours : l'icône respire et porte le nombre de tâches. */
.activity.busy {
  color: var(--accent);
}
.activity .count {
  position: absolute;
  top: 2px;
  right: 2px;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
}
.mobile-top {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: calc(var(--safe-top) + 10px) 12px 10px;
  background: rgb(var(--bar-rgb));
  border-bottom: 1px solid var(--separator);
}
.search {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: var(--space-2);
  height: 38px;
  padding: 0 12px;
  border-radius: var(--radius);
  background: rgba(var(--fg-rgb), 0.06);
  box-shadow: inset 0 0 0 1px var(--separator);
  color: var(--text-2);
}
.search input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: none;
  font-size: 15px;
}
.top-btn {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: 0;
  border-radius: var(--radius);
  background: none;
  color: var(--text-2);
}
.top-btn.on {
  color: var(--accent);
}
.top-btn {
  flex: none;
}
.top-me {
  width: auto;
  min-width: 40px;
}
.me {
  width: var(--me-size, 36px);
  height: var(--me-size, 36px);
  border-radius: 50%;
  object-fit: cover;
  box-shadow: 0 0 0 2px var(--accent-soft);
}
.top-btn.on .me {
  box-shadow: 0 0 0 2px var(--accent);
}
</style>
