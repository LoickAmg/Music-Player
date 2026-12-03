<script setup lang="ts">
import { ref } from "vue";
import { api } from "@/lib/api";
import type { RecognizedSong } from "@/lib/types";
import Icon from "@/components/Icon.vue";

// Reconnaître un son (#26) : quelques secondes écoutées au micro, ou un fichier audio, envoyés à
// AudD avec la clé d'API de la personne (gardée sur cet appareil, jamais dans le dépôt).
const emit = defineEmits<{ search: [query: string] }>();

const KEY = "mp:audd";
const LISTEN_SECONDS = 10;
const token = ref(localStorage.getItem(KEY) ?? "");
const busy = ref<"listening" | "searching" | null>(null);
const found = ref<RecognizedSong | null>(null);
const notFound = ref(false);
const error = ref<string | null>(null);

function saveToken() {
  localStorage.setItem(KEY, token.value.trim());
}

async function identify(audio: Blob) {
  busy.value = "searching";
  try {
    const bytes = Array.from(new Uint8Array(await audio.arrayBuffer()));
    found.value = await api.recognizeSound(bytes, token.value);
    notFound.value = found.value === null;
  } catch (e) {
    error.value = String(e);
  } finally {
    busy.value = null;
  }
}

function reset() {
  found.value = null;
  notFound.value = false;
  error.value = null;
}

async function listen() {
  reset();
  saveToken();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (e) {
    error.value = `Micro inaccessible (${e instanceof Error ? e.message : e}). Autorise le micro pour l'appli, ou choisis un fichier.`;
    return;
  }
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => chunks.push(event.data);
  recorder.onstop = () => {
    stream.getTracks().forEach((track) => track.stop());
    void identify(new Blob(chunks, { type: recorder.mimeType }));
  };
  busy.value = "listening";
  recorder.start();
  setTimeout(() => recorder.stop(), LISTEN_SECONDS * 1000);
}

async function pickFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  reset();
  saveToken();
  await identify(file);
}
</script>

<template>
  <section class="card recognize" aria-label="Reconnaître un son">
    <h2 class="title">Reconnaître un son</h2>
    <label class="field">
      <span class="muted small">Clé d'API AudD (gratuite à l'essai sur audd.io), gardée sur cet appareil</span>
      <input v-model="token" class="fieldbox" type="password" autocomplete="off" spellcheck="false" aria-label="Clé d'API AudD" @change="saveToken" />
    </label>
    <div class="row">
      <button type="button" class="pill pill-accent" :disabled="!!busy || !token.trim()" @click="listen">
        <Icon name="mic" :size="15" /> {{ busy === "listening" ? `J'écoute… (${LISTEN_SECONDS} s)` : "Écouter" }}
      </button>
      <label class="pill pill-ghost" :class="{ disabled: !!busy || !token.trim() }">
        <Icon name="import" :size="15" /> Choisir un fichier
        <input type="file" accept="audio/*" hidden :disabled="!!busy || !token.trim()" @change="pickFile" />
      </label>
    </div>
    <p v-if="busy === 'searching'" class="muted small">Recherche en cours…</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="notFound" class="muted">Aucun morceau reconnu : rapproche-toi de la source, ou essaie un passage plus net.</p>
    <div v-if="found" class="result">
      <strong>{{ found.title }}</strong>
      <span class="muted small">{{ found.artist }}<template v-if="found.album"> · {{ found.album }}</template><template v-if="found.release_date"> · {{ found.release_date }}</template></span>
      <button type="button" class="pill pill-accent" @click="emit('search', `${found.artist} - ${found.title}`)">
        <Icon name="import" :size="15" /> Chercher à télécharger
      </button>
    </div>
  </section>
</template>

<style scoped>
.recognize {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}
.title {
  margin: 0;
  font-size: 16px;
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.result {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-1);
}
.disabled {
  opacity: 0.5;
  pointer-events: none;
}
</style>
