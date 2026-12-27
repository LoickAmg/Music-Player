<script setup lang="ts">
defineProps<{ eyebrow: string; title: string; description?: string }>();
</script>

<template>
  <header class="page-heading">
    <div class="heading-copy">
      <p class="heading-category">{{ eyebrow }}</p>
      <h1 class="page-title">{{ title }}</h1>
      <p v-if="description" class="heading-description">{{ description }}</p>
    </div>
    <div v-if="$slots.default" class="heading-actions"><slot /></div>
  </header>
</template>

<style scoped>
.page-heading {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px 24px;
  margin-bottom: clamp(20px, 2.5vw, 32px);
  min-width: 0;
}
.heading-copy { min-width: 0; flex: 1; }
.heading-category {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0 0 8px;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}
.heading-category::before {
  content: "";
  width: 18px;
  height: 5px;
  flex: none;
  background: var(--accent);
  clip-path: polygon(18% 0, 100% 0, 82% 100%, 0 100%);
}
.page-title {
  margin: 0;
  font-size: clamp(36px, 3.8vw, 58px);
  line-height: 1.04;
  overflow-wrap: anywhere;
}
.page-title::after { display: none; }
.heading-description {
  max-width: 65ch;
  margin: 8px 0 0;
  color: var(--text-2);
  font-size: 14px;
  line-height: 1.5;
}
.heading-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
@media (hover: hover) {
  .heading-actions :deep(.pill:hover:not(:active)) { transform: translateY(-1px); }
}
@media (max-width: 760px), (pointer: coarse) and (max-width: 1100px) {
  .page-heading { flex-direction: column; align-items: stretch; gap: 14px; margin-bottom: 22px; }
  .page-title { font-size: clamp(32px, 6vw, 42px); }
  .heading-category { font-size: 10px; }
  .heading-description { font-size: 13px; }
}
</style>
