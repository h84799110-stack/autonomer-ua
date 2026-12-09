// Обгортка: додає онлайн-економіку (/api/ox/*) до ІСНУЮЧОГО Worker, не замінюючи його обробників.
// Усе, що не починається з /api/ox/, і всі інші події (scheduled, queue тощо) йдуть у ваш Worker як раніше.
import { handleOx, scheduledOx } from './ox.js';

export function withOx(existing) {
  return {
    ...existing,
    async fetch(request, env, ctx) {
      const r = await handleOx(request, env);              // null, якщо шлях не /api/ox/*
      if (r) return r;
      return existing.fetch(request, env, ctx);            // ваш код без змін
    },
    async scheduled(event, env, ctx) {
      ctx.waitUntil(scheduledOx(env));                     // закриття аукціонів ox
      if (existing.scheduled) await existing.scheduled(event, env, ctx);   // ваші власні cron-задачі
    },
  };
}
