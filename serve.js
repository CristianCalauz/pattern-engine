const types = {
  css: 'text/css; charset=utf-8',
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  png: 'image/png',
};

Deno.serve({ hostname: '127.0.0.1', port: 8080 }, async request => {
  const path = new URL(request.url).pathname;
  const file = path === '/' ? 'index.html' : path.slice(1);
  const kind = file.split('.').at(-1);
  if (!/^[a-z][a-z0-9-]*\.[a-z]+$/.test(file) || !Object.hasOwn(types, kind)) return new Response('Not found', { status: 404 });
  try {
    const body = await Deno.readFile(new URL(`./dist/${file}`, import.meta.url));
    return new Response(body, { headers: { 'Content-Type': types[kind], 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return new Response('Not found', { status: 404 });
    throw error;
  }
});
