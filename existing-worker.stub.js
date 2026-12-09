// ТІЛЬКИ ДЛЯ ТЕСТІВ: імітація вашого наявного Worker. У проєкт не копіювати.
export default {
  calls: { fetch: 0, scheduled: 0 },
  async fetch(request) { this.calls.fetch++; return new Response('existing:' + new URL(request.url).pathname, { status: 200 }); },
  async scheduled() { this.calls.scheduled++; },
  async queue() { return 'q'; },
};
