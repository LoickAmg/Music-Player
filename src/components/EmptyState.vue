<script setup lang="ts">
import Icon from "./Icon.vue";
defineProps<{ icon: string; title: string; description: string }>();
</script>

<template>
  <section class="empty-state">
    <span class="state-icon"><Icon :name="icon" :size="24" /></span>
    <div class="state-copy">
      <h2>{{ title }}</h2>
      <p>{{ description }}</p>
      <div v-if="$slots.default" class="state-actions"><slot /></div>
    </div>
  </section>
</template>

<style scoped>
.empty-state {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  padding: clamp(18px, 2.5vw, 30px);
  border: 1px solid var(--separator);
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--bg-elevated) 55%, transparent);
  box-shadow: inset 3px 0 0 color-mix(in srgb, var(--accent) 68%, transparent);
}
.state-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 46px;
  height: 46px;
  border-radius: var(--radius);
  background: var(--accent-soft);
  color: var(--accent);
}
.state-copy { min-width: 0; }
h2 { margin: 0; font-size: 18px; letter-spacing: -0.02em; line-height: 1.3; }
p { margin: 5px 0 0; color: var(--text-2); max-width: 58ch; line-height: 1.5; }
.state-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
@media (max-width: 480px) {
  .empty-state { gap: 12px; }
  .state-icon { width: 38px; height: 38px; }
}
</style>
