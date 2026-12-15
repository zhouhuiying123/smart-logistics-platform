<script setup lang="ts">
import { RouterLink, RouterView, useRoute } from 'vue-router'
import { useTracking } from '@/composables/tracking'

const route = useRoute()
const { connected } = useTracking()

const icons: Record<string, string> = {
  '/data': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  '/map': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 21s-7-5.4-7-11a7 7 0 1 1 14 0c0 5.6-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  '/tasks': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 7h11v8H3zM14 10h4l3 3v2h-7z"/><circle cx="7" cy="17.5" r="1.6"/><circle cx="17" cy="17.5" r="1.6"/></svg>',
  '/dashboard': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M5 20v-6M11 20V5M17 20v-9M3 20h18"/></svg>',
}

const navItems = [
  { to: '/data', label: '基础数据' },
  { to: '/map', label: '地图可视化' },
  { to: '/tasks', label: '调度任务' },
  { to: '/dashboard', label: '运营仪表盘' },
]

function isActive(to: string) {
  return route.path === to || (to !== '/' && route.path.startsWith(to))
}
</script>

<template>
  <div class="layout">
    <header class="top-bar">
      <div class="brand">
        <span class="brand-icon" v-html="icons['/tasks']" />
        <span class="brand-copy">
          <small>SMART LOGISTICS</small>
          <strong>智慧物流配送与路径优化平台</strong>
        </span>
      </div>
      <nav class="nav">
        <RouterLink
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          :class="['nav-link', { active: isActive(item.to) }]"
        >
          <span class="nav-icon" v-html="icons[item.to]" />{{ item.label }}
        </RouterLink>
      </nav>
      <div class="ws-status" :title="connected ? '已连接实时追踪' : '未连接'">
        <span class="dot" :class="{ on: connected }" />
        {{ connected ? '实时追踪在线' : '离线' }}
      </div>
    </header>

    <main class="main">
      <RouterView />
    </main>
  </div>
</template>

<style>
:root {
  --c-primary: #1b4d7a;
  --c-primary-strong: #142e4d;
  --c-accent: #2e6fa3;
  --c-accent-soft: #eaf1f7;
  --c-success: #2e8b57;
  --c-success-soft: #e4f2ea;
  --c-warn: #c07a1a;
  --c-warn-soft: #f9eedd;
  --c-danger: #b23b32;
  --c-danger-soft: #f9e9e7;
  --c-neutral: #5a6b7c;
  --c-neutral-soft: #edf1f5;
  --c-text: #24384c;
  --c-text-2: #55677a;
  --c-text-3: #8a97a6;
  --c-line: #e3eaf1;
  --c-bg: #f4f6f9;
  --c-card: #ffffff;
  --radius: 10px;
  --shadow: 0 1px 2px rgba(20, 46, 77, 0.04), 0 4px 16px rgba(20, 46, 77, 0.06);
}
body {
  margin: 0;
  font-family: "PingFang SC", "Microsoft YaHei", -apple-system, "Segoe UI", sans-serif;
  color: var(--c-text);
  background: var(--c-bg);
}
</style>

<style scoped>
.layout {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--c-bg);
}
.top-bar {
  display: flex;
  align-items: center;
  padding: 0 36px;
  min-height: 98px;
  background: linear-gradient(105deg, #326a91, #3a7398 55%, #326b91);
  color: #fff;
  gap: 32px;
  box-shadow: 0 3px 16px rgba(20, 46, 77, 0.12);
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 13px;
  white-space: nowrap;
  flex: none;
}
.brand-icon { width: 50px; height: 50px; display: grid; place-items: center; color: #fff; border: 1px solid rgba(255, 255, 255, 0.34); border-radius: 12px; background: rgba(255, 255, 255, 0.14); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18); }
.brand-icon svg { width: 27px; height: 27px; }
.brand-copy { display: flex; flex-direction: column; gap: 3px; }
.brand-copy small { color: rgba(255, 255, 255, 0.76); font-size: 9px; font-weight: 700; letter-spacing: 2.2px; line-height: 1; }
.brand-copy strong { color: #fff; font-size: 27px; font-weight: 780; letter-spacing: 1.2px; line-height: 1.2; text-shadow: 0 1px 10px rgba(11, 35, 55, 0.18); }
.nav-icon { display: inline-flex; flex: none; }
.nav-icon svg { width: 19px; height: 19px; }
.nav { display: flex; align-items: flex-end; align-self: stretch; gap: 3px; min-width: 0; height: auto; border-bottom: 1px solid rgba(255, 255, 255, 0.24); }
.nav-link {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 48px;
  color: rgba(255, 255, 255, 0.82);
  padding: 0 16px;
  border: 1px solid transparent;
  border-bottom: 0;
  border-radius: 10px 10px 0 0;
  background: transparent;
  font-size: 17px;
  font-weight: 600;
  letter-spacing: 0.2px;
  text-decoration: none;
  white-space: nowrap;
  transition: color 0.18s, background 0.18s, border-color 0.18s;
}
.nav-link:hover { color: #fff; background: rgba(255, 255, 255, 0.1); }
.nav-link.active { height: 57px; margin-bottom: -1px; color: #fff; border-color: rgba(12, 38, 60, 0.28); border-bottom-color: #285777; background: #285777; font-weight: 750; }
.nav-link.active .nav-icon { color: #a9d1ec; }
.nav-link:focus-visible { outline: 3px solid rgba(255, 255, 255, 0.62); outline-offset: 2px; }
.ws-status {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
  color: rgba(255, 255, 255, 0.94);
  padding: 6px 14px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 999px;
  background: rgba(20, 46, 77, 0.18);
}
.dot { width: 8px; height: 8px; border-radius: 50%; background: #b3544c; }
.dot.on { background: #6fcf97; box-shadow: 0 0 6px rgba(111, 207, 151, 0.8); }
.main { flex: 1; padding: 24px 28px; overflow: auto; }
@media (max-width: 1240px) {
  .top-bar { gap: 18px; padding-inline: 24px; }
  .brand-copy strong { font-size: 22px; letter-spacing: 0.6px; }
  .brand-icon { width: 46px; height: 46px; }
  .nav { gap: 6px; }
  .nav-link { gap: 6px; padding-inline: 11px; font-size: 15px; }
}
@media (max-width: 980px) {
  .top-bar { min-height: 0; flex-wrap: wrap; gap: 10px 16px; padding: 14px 20px 0; }
  .brand-copy strong { font-size: 20px; }
  .nav { order: 3; align-self: auto; width: 100%; height: 49px; overflow-x: auto; padding: 0 2px; scrollbar-width: none; }
  .nav::-webkit-scrollbar { display: none; }
  .nav-link { flex: none; }
  .ws-status { margin-left: auto; }
}
@media (max-width: 560px) {
  .top-bar { padding-inline: 14px; }
  .brand { gap: 9px; }
  .brand-icon { width: 38px; height: 38px; border-radius: 10px; }
  .brand-icon svg { width: 23px; height: 23px; }
  .brand-copy small { font-size: 8px; letter-spacing: 1.7px; }
  .brand-copy strong { font-size: clamp(17px, 4.5vw, 20px); letter-spacing: 0; }
  .ws-status { padding: 5px 9px; font-size: 12px; }
  .nav-link { height: 46px; padding-inline: 11px; font-size: 14px; }
  .nav-link.active { height: 49px; }
  .nav-icon svg { width: 17px; height: 17px; }
  .main { padding: 16px 14px; }
}
</style>
