const types = {
  css: 'text/css; charset=utf-8',
  html: 'text/html; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  jpg: 'image/jpeg',
  json: 'application/json; charset=utf-8',
  png: 'image/png',
  wasm: 'application/wasm',
};

export async function serveAsset(request) {
  const path = new URL(request.url).pathname;
  if (path === '/prototype') return Response.redirect(new URL('/prototype/', request.url));
  const prototype = path.startsWith('/prototype/');
  const name = path.slice(prototype ? '/prototype/'.length : 1) || 'index.html';
  const kind = name.split('.').at(-1);
  if (!/^(?:pkg\/)?[a-z][a-z0-9_-]*\.[a-z]+$/.test(name) || !Object.hasOwn(types, kind)) return new Response('Not found', { status: 404 });
  try {
    const body = await Deno.readFile(new URL(`./${prototype ? 'dist' : 'crystal-web'}/${name}`, import.meta.url));
    return new Response(body, { headers: { 'Content-Type': types[kind], 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof Deno.errors.NotFound) return new Response('Not found', { status: 404 });
    throw error;
  }
}

if (import.meta.main) {
  Deno.serve({ hostname: '127.0.0.1', port: 8080 }, serveAsset);
}
