async function connect(profile) {
  const deadline = Date.now() + 10000;
  let port;
  while (!port && Date.now() < deadline) {
    try {
      port = (await Deno.readTextFile(profile + '/DevToolsActivePort')).split(
        /\r?\n/,
      )[0];
    } catch (error) {
      const stillWriting = Deno.build.os === 'windows' &&
        error.message.includes('(os error 32)');
      if (!(error instanceof Deno.errors.NotFound) && !stillWriting) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (!port) throw new Error('Chrome DevTools did not start');
  const targetsUrl = 'http://127.0.0.1:' + port + '/json/list';
  const tabDeadline = Date.now() + 10000;
  let tab;
  while (!tab && Date.now() < tabDeadline) {
    const targets = await (await fetch(targetsUrl)).json();
    tab = targets.find((target) => target.type === 'page' && target.webSocketDebuggerUrl);
    if (!tab) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!tab) throw new Error('No browser page was available for the benchmark');
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const pending = new Map();
  let next = 0;
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const command = pending.get(id);
    if (command) {
      pending.delete(id);
      if (error) command.reject(new Error(error.message));
      else command.resolve(result);
    }
  };
  socket.onclose = () => {
    for (const { reject } of pending.values()) {
      reject(new Error('Chrome DevTools closed'));
    }
  };
  return {
    close: () => socket.close(),
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      }),
  };
}

async function cleanChrome(browser, scratch, profile) {
  if (browser) {
    try {
      browser.kill();
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
    await browser.status;
  }
  const separator = Deno.build.os === 'windows' ? '\\' : '/';
  const resolved = await Deno.realPath(profile);
  if (
    !resolved.startsWith(scratch + separator + 'pattern-attachment-chrome-')
  ) {
    throw new Error('Unexpected Chrome profile path: ' + resolved);
  }
  await Deno.remove(resolved, { recursive: true });
}

export async function withBenchmarkChrome(chrome, flags, run) {
  const target = new URL('./target/', import.meta.url);
  await Deno.mkdir(target, { recursive: true });
  const scratch = await Deno.realPath(target);
  const profile = await Deno.makeTempDir({
    dir: scratch,
    prefix: 'pattern-attachment-chrome-',
  });
  let browser;
  let session;
  try {
    browser = new Deno.Command(chrome, {
      args: [
        '--headless=new',
        '--remote-debugging-port=0',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--user-data-dir=' + profile,
        ...flags,
        'about:blank',
      ],
      stdout: 'null',
      stderr: 'null',
    }).spawn();
    session = await connect(profile);
    return await run(session.send, profile);
  } finally {
    session?.close();
    try {
      await cleanChrome(browser, scratch, profile);
    } catch (error) {
      console.warn(
        'Could not clean up temporary Chrome profile:',
        error.message,
      );
    }
  }
}
